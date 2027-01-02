import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  buildUrl,
  deviceCookie,
  LOCAL_HOST_NAME,
  MAX_TERMINALS,
  SOCKET_CLOSE_UNAUTHORIZED,
  TERMINAL_KEPT_CHARS,
  TERMINAL_MAX_WAITING_BYTES,
  terminalSocketPath,
  toolNames,
  type Id,
  type Pty,
  type PtyOptions,
  type TerminalInput,
  type TerminalOutput,
} from '@orc/contracts';
import type WebSocket from 'ws';
import { makeRepo, pairLocal, send, startBench, testPlatform, waitFor, type Bench, type Browser, type RawRequest } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

// `ws` belongs to the socket plugin. Unlike Node's own client it can send any Host and Origin.
const Socket = createRequire(createRequire(import.meta.url).resolve('@fastify/websocket'))('ws') as typeof WebSocket;

/** A shell that only notes down what happens to it. */
interface Shell extends PtyOptions {
  typed: string;
  sizes: [number, number][];
  isPaused: boolean;
  kills: number;
  end(code: number): void;
}
let shells: Shell[] = [];
/** What opens real shells, and reports them to the daemon. */
const real = testPlatform(process.cwd());
let isReal = false;
const openShell = async (options: PtyOptions): Promise<Pty> => {
  if (isReal) return real.openShell(options);
  const { promise: exit, resolve: end } = Promise.withResolvers<number>();
  const shell: Shell = { ...options, typed: '', sizes: [], isPaused: false, kills: 0, end };
  shells.push(shell);
  return {
    shell: 'Fake',
    exit,
    write: text => void (shell.typed += text),
    resize: (...size) => void shell.sizes.push(size),
    pause: () => void (shell.isPaused = true),
    resume: () => void (shell.isPaused = false),
    kill: async () => {
      shell.kills += 1;
      end(1);
    },
  };
};

let bench: Bench;
beforeAll(async () => {
  bench = await startBench([], { platform: { openShell, onProcess: real.onProcess } });
});
afterEach(async () => {
  for (const { id } of await list()) await bench.browser.call('closeTerminal', { params: { id } });
  shells = [];
  isReal = false;
});
afterAll(() => bench?.stop());

const SIZE = { columns: 80, rows: 24 };
const list = (projectId = bench.projectId) => bench.browser.call('listTerminals', { params: { id: projectId } });
const ask = (body: { taskId?: Id } = {}, projectId = bench.projectId) => bench.browser.ask('openTerminal', { params: { id: projectId }, body: { ...SIZE, ...body } });
const open = (body?: { taskId?: Id }, projectId?: Id) => ask(body, projectId).then(({ json }) => json as { id: Id });

interface Screen {
  frames: TerminalOutput[];
  text(): string;
  type(input: TerminalInput | string): void;
  closed: Promise<[number, string]>;
  raw: WebSocket;
}
const watch = (id: string, { browser = bench.browser, origin = `http://${LOCAL_HOST_NAME}:${bench.app.port}` }: { browser?: Pick<Browser, 'token'>; origin?: string | null } = {}): Promise<Screen> =>
  new Promise((resolve, reject) => {
    const { port } = bench.app;
    const raw = new Socket(`ws://127.0.0.1:${port}${terminalSocketPath(id)}`, {
      headers: { host: `${LOCAL_HOST_NAME}:${port}`, ...(origin && { origin }), cookie: `${deviceCookie(port)}=${browser.token}` },
    });
    const frames: TerminalOutput[] = [];
    raw.on('message', data => frames.push(JSON.parse(String(data))));
    raw.on('error', reject);
    const closed = new Promise<[number, string]>(done => raw.on('close', (code, reason) => done([code, String(reason)])));
    raw.on('open', () =>
      resolve({
        frames,
        text: () => frames.map(frame => ('data' in frame ? frame.data : '')).join(''),
        type: input => raw.send(typeof input === 'string' ? input : JSON.stringify(input)),
        closed,
        raw,
      }),
    );
  });

/** A task with a folder, as its worker would have it. */
const taskWithFolder = async (): Promise<{ id: Id; dir: string }> => {
  const { id } = await bench.browser.call('createTask', { params: { id: bench.projectId }, body: { title: 'One', brief: 'Do it', acceptance: 'Done', role: 'developer' } });
  const dir = path.join(bench.dir, 'trees', id.slice(0, 8));
  await runGit(testPlatform(bench.dataDir), bench.repo, 'worktree', 'add', '--quiet', '-b', `task-${id}`, dir);
  bench.app.store.tx(w => w.updateTask(id, { worktree: dir }, Date.now()));
  return { id, dir };
};

it('opens a shell in the folder of the project, and shows it to every page that watches', async () => {
  const view = await open();
  expect(view).toEqual({ id: view.id, projectId: bench.projectId, taskId: null, shell: 'Fake', exitCode: null });
  const [shell] = shells as [Shell];
  expect([shell.cwd, shell.columns, shell.rows]).toEqual([(await bench.browser.call('getProject', { params: { id: bench.projectId } })).rootPath, 80, 24]);

  shell.onData('early ');
  const one = await watch(view.id);
  shell.onData('both ');
  const two = await watch(view.id);
  shell.onData('end');
  await waitFor('the output', () => one.text() === 'early both end' && two.text() === 'early both end');
  expect(two.frames).toEqual([{ t: 'start', terminal: view, data: 'early both ' }, { t: 'output', data: 'end' }]);

  one.type({ t: 'input', data: 'ls\r' });
  two.type({ t: 'size', columns: 100, rows: 30 });
  await waitFor('the input', () => shell.typed === 'ls\r' && shell.sizes.length === 1);
  expect(shell.sizes).toEqual([[100, 30]]);

  // Closing the pages leaves it running.
  one.raw.close();
  two.raw.close();
  await Promise.all([one.closed, two.closed]);
  expect([shell.kills, await list()]).toEqual([0, [view]]);

  const again = await watch(view.id);
  shell.end(3);
  expect(await again.closed).toEqual([1000, 'ended']);
  expect(again.frames.at(-1)).toEqual({ t: 'exit', exitCode: 3 });
  // Its last output can still be read, and what it left behind was ended.
  expect([shell.kills, await list()]).toEqual([1, [{ ...view, exitCode: 3 }]]);
  const late = await watch(view.id);
  expect(await late.closed).toEqual([1000, 'ended']);
  expect(late.frames.map(({ t }) => t)).toEqual(['start', 'exit']);
});

it('keeps the last of a long output, from the start of a line on', async () => {
  const { id } = await open();
  const [shell] = shells as [Shell];
  const line = `${'x'.repeat(98)}\r\n`;
  for (let i = 0; i < 300; i++) shell.onData(line.repeat(10));
  const { frames } = await watch(id);
  const { data } = (await waitFor('the start', () => frames[0])) as Extract<TerminalOutput, { t: 'start' }>;
  expect(data.length).toBeGreaterThan(TERMINAL_KEPT_CHARS - 200);
  expect(data.length).toBeLessThanOrEqual(TERMINAL_KEPT_CHARS);
  expect(data.startsWith(line)).toBe(true);
});

it('lets the program wait for a page that reads slowly', async () => {
  const { id } = await open();
  const [shell] = shells as [Shell];
  const [slow, quick] = [await watch(id), await watch(id)];
  slow.raw.pause();
  // More than the system keeps for a connection by itself.
  let sent = 0;
  const piece = 'x'.repeat(64 * 1024);
  while (!shell.isPaused && sent < 40 * TERMINAL_MAX_WAITING_BYTES) {
    shell.onData(piece);
    sent += piece.length;
    await new Promise(done => setImmediate(done));
  }
  expect(shell.isPaused).toBe(true);
  await waitFor('the quick one', () => quick.text().length === sent);
  expect(shell.isPaused).toBe(true);
  slow.raw.resume();
  await waitFor('the slow one', () => slow.text().length === sent);
  await waitFor('going on', () => !shell.isPaused);

  slow.raw.pause();
  while (!shell.isPaused) shell.onData(piece);
  slow.raw.terminate();
  await waitFor('going on without it', () => !shell.isPaused);
});

it('refuses what is not for it', async () => {
  const { id } = await open();
  const { id: taskId } = await taskWithFolder();
  const other = path.join(bench.dir, 'other');
  await makeRepo(testPlatform(bench.dataDir), other);
  const otherId = (await bench.browser.call('addProject', { body: { rootPath: other } })).id;

  const code = async (answer: ReturnType<typeof ask>) => (await answer).json.error?.code;
  expect(await code(ask({}, 'nobody'))).toBe('not_found');
  expect(await code(ask({ taskId }, otherId))).toBe('not_found');
  expect(await code(ask({ taskId: 'nobody' }))).toBe('not_found');
  const without = await bench.browser.call('createTask', { params: { id: bench.projectId }, body: { title: 'Two', brief: 'Do it', acceptance: 'Done', role: 'developer' } });
  expect(await code(ask({ taskId: without.id }))).toBe('not_found');
  // A folder is never taken from the page.
  for (const extra of [{ cwd: 'C:\\' }, { folder: '/' }, { columns: 0 }]) expect(await code(ask(extra as never))).toBe('invalid');
  expect(shells).toHaveLength(1);
  expect(await list(otherId)).toEqual([]);
  expect((await bench.browser.ask('listTerminals', { params: { id: 'nobody' } })).status).toBe(404);
  expect((await bench.browser.ask('closeTerminal', { params: { id: 'nobody' } })).status).toBe(404);
  expect(await (await watch('nobody')).closed).toEqual([1008, 'not_found']);

  for (const wrong of ['ls', '{"t":"input"}', '{"t":"input","data":"x","more":1}', '{"t":"size","columns":1e9,"rows":1}']) {
    const screen = await watch(id);
    screen.type(wrong);
    expect(await screen.closed, wrong).toEqual([1008, 'input']);
  }
  const long = await watch(id);
  long.type({ t: 'input', data: 'x'.repeat(1_024) });
  expect((await long.closed)[0]).toBe(1009);
  expect([shells[0]!.typed, shells[0]!.sizes, shells[0]!.kills]).toEqual(['', [], 0]);
});

it('opens no more than the limit, also when asked many times at once', async () => {
  const answers = await Promise.all(Array.from({ length: MAX_TERMINALS + 3 }, () => ask()));
  expect(answers.map(({ status }) => status).sort()).toEqual([...Array(MAX_TERMINALS).fill(200), 409, 409, 409]);
  expect(shells).toHaveLength(MAX_TERMINALS);
  const [first] = await list();
  await bench.browser.call('closeTerminal', { params: { id: first!.id } });
  expect((await ask()).status).toBe(200);
});

it('is for a page on the PC alone', async () => {
  const { id } = await open();
  const host = `${LOCAL_HOST_NAME}:${bench.app.port}`;
  for (const origin of [null, 'null', 'http://evil.example', `https://${host}`, `http://localhost:${bench.app.port}`]) await expect(watch(id, { origin }), String(origin)).rejects.toThrow('403');
  await expect(watch(id, { browser: { token: 'x'.repeat(43) } })).rejects.toThrow('401');

  // What an agent has is a token for its tools, and it opens nothing here.
  const token = 'agent-token-that-is-good-for-its-tools';
  const proofs: Partial<RawRequest>[] = [{}, { cookie: token }, { headers: { authorization: `Bearer ${token}` } }];
  const requests: RawRequest[] = [
    { path: buildUrl('listTerminals', { params: { id: bench.projectId } }) },
    { method: 'POST', path: buildUrl('openTerminal', { params: { id: bench.projectId } }), body: SIZE, origin: `http://${host}` },
    { method: 'DELETE', path: buildUrl('closeTerminal', { params: { id } }), origin: `http://${host}` },
    { path: terminalSocketPath(id), origin: `http://${host}`, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } },
  ];
  for (const request of requests) {
    for (const proof of proofs) {
      const headers = { ...request.headers, ...proof.headers };
      expect((await send(bench.app.port, { ...request, ...proof, headers })).status, request.path).toBe(401);
    }
  }
  const evil = { ...requests[1]!, cookie: bench.browser.token, origin: 'http://evil.example' };
  expect((await send(bench.app.port, evil)).status).toBe(403);
  expect(toolNames.filter(name => /terminal|shell/.test(name))).toEqual([]);
  expect(shells).toHaveLength(1);
});

it('cuts off a device whose access was removed', async () => {
  const { id } = await open();
  const second = await pairLocal(bench.app);
  const [mine, theirs] = [await watch(id), await watch(id, { browser: second })];
  const devices = await second.call('me');
  await bench.browser.call('revokeDevice', { params: { id: devices.device.id } });
  expect(await theirs.closed).toEqual([SOCKET_CLOSE_UNAUTHORIZED, 'revoked']);
  shells[0]!.onData('secret');
  await waitFor('the other one', () => mine.text() === 'secret');
  expect(theirs.text()).toBe('');
});

it('ends with its project', async () => {
  const folder = path.join(bench.dir, 'short-lived');
  await makeRepo(testPlatform(bench.dataDir), folder);
  const projectId = (await bench.browser.call('addProject', { body: { rootPath: folder } })).id;
  const { id } = await open({}, projectId);
  const screen = await watch(id);
  await bench.browser.call('removeProject', { params: { id: projectId } });
  expect(await screen.closed).toEqual([1000, 'ended']);
  expect((await ask({}, projectId)).status).toBe(404);
  expect((await watch(id).then(({ closed }) => closed))[1]).toBe('not_found');
});

it('leaves no trace of what was on the screen', async () => {
  const { id } = await open();
  const screen = await watch(id);
  screen.type({ t: 'input', data: 'typed-words' });
  shells[0]!.onData('shown-words');
  await waitFor('both', () => shells[0]!.typed !== '' && screen.text() !== '');
  expect(JSON.stringify(bench.events())).not.toMatch(/typed-words|shown-words/);
});

it('makes way when the folder of a task is removed, unless there is work in it, and ends with MINION', async () => {
  isReal = true;
  const discard = (id: Id) => bench.browser.ask('taskAction', { params: { id }, body: { action: 'discard_worktree' } });
  const openReal = async (taskId?: Id) => {
    const { id } = await open({ ...(taskId !== undefined && { taskId }) });
    const screen = await watch(id);
    await waitFor('the console', () => screen.text().includes('\x1b[c') || screen.text().length > 20);
    screen.type({ t: 'input', data: '\x1b[?1;2c' });
    // Put together there, so that the echo of the line doesn't look like its output.
    screen.type({ t: 'input', data: `node -p "'<' + process.cwd() + '>'"\r` });
    await waitFor('the folder', () => /<[^+]+>/.test(screen.text()));
    return { id, screen };
  };

  const task = await taskWithFolder();
  const { id, screen } = await openReal(task.id);
  expect(screen.text()).toContain(path.basename(task.dir));
  const work = path.join(task.dir, 'work.txt');
  writeFileSync(work, 'Not committed yet');
  expect((await discard(task.id)).json.error).toMatchObject({ code: 'conflict' });
  expect((await list()).map(view => [view.id, view.exitCode])).toEqual([[id, null]]);
  rmSync(work);
  expect((await discard(task.id)).status).toBe(200);
  expect(existsSync(task.dir)).toBe(false);
  expect(await screen.closed).toEqual([1000, 'ended']);
  expect((await list()).map(view => view.id)).not.toContain(id);

  const last = await openReal();
  // Nothing may be recorded afterwards that a start would have to end.
  const before = bench.app.store.read.processes().length;
  await bench.restart();
  expect([(await last.screen.closed)[1], before, bench.app.store.read.processes().length]).toEqual(['ended', 1, 0]);
  expect(await list()).toEqual([]);
});
