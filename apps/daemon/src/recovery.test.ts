import { fork, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir, uptime } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LEAD_ROLE, type StoredEvent } from '@orc/contracts';
import { openStore } from '@orc/db';
import { createFakeProvider } from '@orc/provider-fake';
import { startApp, type App } from './app.ts';
import { browserOn, cookieIn, makeRepo, newKey, pairLocal, send, testPlatform, waitFor } from './testing/bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let dir: string;
let dataDir: string;
let child: ChildProcess | null;
let app: App | null;
let pids: number[];

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orc-crash-'));
  dataDir = path.join(dir, 'data');
  child = null;
  app = null;
  pids = [];
});
afterEach(async () => {
  child?.kill('SIGKILL');
  await app?.stop();
  // Only pids that our own program printed.
  for (const pid of pids) if (isRunning(pid)) process.kill(pid, 'SIGKILL');
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const startChild = async (): Promise<{ port: number; link: string }> => {
  const messages: { port?: number; link?: string; pids?: number[] }[] = [];
  child = fork(path.join(import.meta.dirname, 'testing', 'crash-daemon.ts'), [dataDir], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: [] });
  child.on('message', message => {
    messages.push(message as (typeof messages)[number]);
    if ((message as { pids?: number[] }).pids) pids.push(...(message as { pids: number[] }).pids);
  });
  const { port, link } = await waitFor('the child daemon', () => messages.find(message => message.port), 20_000);
  return { port: port as number, link: link as string };
};

it('recovers from a daemon that was killed in the middle of a turn', async () => {
  const platform = testPlatform(dataDir);
  const repo = path.join(dir, 'repo');
  await makeRepo(platform, repo);
  const { port, link } = await startChild();

  // A second daemon on the same data is refused while this one lives.
  const config = { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: dir } as const;
  await expect(startApp(config, { platform, log: () => {} })).rejects.toMatchObject({ code: 'conflict', details: { pid: child?.pid, port } });

  const host = `minion.localhost:${port}`;
  const paired = await send(port, { method: 'POST', path: '/api/auth/exchange', origin: `http://${host}`, body: { code: new URL(link).hash.slice(6), name: 'PC' } });
  const browser = browserOn(port, cookieIn(paired) as string);
  const { id: projectId } = await browser.call('addProject', { body: { rootPath: repo } });

  // Accounts are added in stage 3, so this one is put into the database directly.
  const side = openStore(path.join(dataDir, 'minion.db'));
  side.tx(w => {
    w.createAccount({ id: 'a1', alias: 'Claude', provider: 'claude', auth: 'subscription', homeDir: dir, sandbox: 'not_applicable', createdAt: Date.now() });
    w.updateAccount('a1', { status: 'ready' });
    w.createAccount({ id: 'a2', alias: 'Codex', provider: 'codex', auth: 'subscription', homeDir: repo, sandbox: 'ready', createdAt: Date.now() });
    w.updateAccount('a2', { status: 'signing_in' });
  });
  side.close();
  await browser.call('saveRole', {
    params: { id: projectId, name: LEAD_ROLE },
    body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null }] },
  });

  const page = await browser.open(0, (await browser.call('overview')).epoch);
  await browser.call('sendMessage', { params: { id: projectId }, body: { idempotencyKey: newKey(), to: 'lead', body: 'Work on it', mode: 'queue' } });
  await waitFor('unfinished text', () => page.events().some(event => event.type === 'turn.text' && event.payload.block === 'b2'));
  await waitFor('the program', () => pids.length === 2);
  const survivor = pids[1] as number;

  const gone = new Promise(done => child?.once('exit', done));
  child?.kill('SIGKILL');
  await gone;
  await page.closed;
  const seen = page.events();
  expect(isRunning(survivor)).toBe(true);

  // The same data, with an agent that answers.
  const fake = createFakeProvider({ provider: 'claude', signedInByDefault: true, scripts: [{ name: 'answers', steps: [{ type: 'text', text: 'Finished after all' }] }] });
  app = await startApp(config, { platform, providers: () => ({ claude: fake, codex: fake }), log: () => {} });
  expect(isRunning(survivor)).toBe(false);
  const { read, epoch } = app.store;
  expect(read.processes()).toEqual([]);
  expect(read.account('a2')?.status).toBe('signed_out');

  // The page's device is still paired, and it continues where the connection broke.
  const back = browserOn(app.port, browser.token);
  const after = seen.at(-1)?.seq as number;
  const rest = await back.open(after, epoch);
  await waitFor('the answer', () => rest.events().filter(event => event.type === 'turn.ended').length === 2);
  const all: StoredEvent[] = [...seen, ...rest.events()];
  expect(all.map(event => event.seq)).toEqual(all.map((_, i) => i + 1));

  const ends = all.filter(event => event.type === 'turn.ended').map(event => event.payload);
  expect(ends).toMatchObject([{ outcome: 'interrupted', reason: expect.stringContaining('was stopped') }, { outcome: 'ok' }]);
  expect(all.find(event => event.type === 'recovery.finished')?.payload).toMatchObject({ turnsInterrupted: [ends[0]?.turnId], processesKilled: expect.any(Number) });
  expect(fake.turns[0]?.request.prompt).toMatch(/Your last turn was interrupted[\s\S]*may be a repeat[\s\S]*> Work on it/);

  const sessionId = read.openLeadSession(projectId)?.id as string;
  const { items } = await back.call('timeline', { params: { id: sessionId } });
  const cut = items.filter(item => item.kind === 'text').at(-1);
  expect(cut).toMatchObject({ block: 'b2', final: false });
  expect(cut?.kind === 'text' && 'answer that is never finished'.startsWith(cut.text) && cut.text.length > 0).toBe(true);
  expect(items.at(-1)).toMatchObject({ message: { sender: 'lead', body: 'Finished after all' } });
});

it('does not start beside programs it cannot end, until the computer was restarted', async () => {
  const platform = {
    ...testPlatform(dataDir),
    reap: async () => {
      throw new Error('No list of processes');
    },
  };
  const config = { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: dir } as const;
  const quiet = createFakeProvider({ provider: 'claude', scripts: [] });
  const overrides = { platform, providers: () => ({ claude: quiet, codex: quiet }), log: () => {} };
  app = await startApp(config, overrides);
  await app.stop();
  const leave = (at: number) => {
    const side = openStore(path.join(dataDir, 'minion.db'));
    side.tx(w => {
      w.emit({ type: 'recovery.finished', payload: { turnsInterrupted: [], processesKilled: 0 }, projectId: null, at });
      w.saveProcess({ ref: { pid: 999_999, startedAt: '1-2', marker: 'gone' }, owner: { kind: 'claude' } });
    });
    side.close();
  };
  leave(Date.now());
  await expect(startApp(config, overrides)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('Restart the computer') });
  // The lock was given back, and an event from before the last boot shows that nothing can be left.
  leave(Date.now() - (uptime() + 3600) * 1000);
  app = await startApp(config, overrides);
  expect(app.store.read.processes()).toEqual([]);
});

it('expires open permission requests of a turn that a restart ended', async () => {
  const platform = testPlatform(dataDir);
  const config = { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: dir } as const;
  const quiet = createFakeProvider({ provider: 'claude', scripts: [] });
  const overrides = { platform, providers: () => ({ claude: quiet, codex: quiet }), log: () => {} };
  app = await startApp(config, overrides);
  await app.stop();

  const side = openStore(path.join(dataDir, 'minion.db'));
  const at = Date.now();
  side.tx(w => {
    w.createProject({ id: 'p', name: 'P', rootPath: dir, baseBranch: 'main', config: { found: false, gates: [], hash: null, error: null }, createdAt: at });
    w.createAccount({ id: 'a', alias: 'A', provider: 'claude', auth: 'subscription', homeDir: dir, sandbox: 'not_applicable', createdAt: at });
    w.createSession({ id: 's', projectId: 'p', taskId: null, role: LEAD_ROLE, accountId: 'a', title: 'S', createdAt: at });
    w.updateSession('s', { tokenHash: 'hash' });
    w.startTurn({ id: 't', sessionId: 's', prompt: 'x', startedAt: at, messageIds: [] });
    w.createApproval({ id: 'ask', projectId: 'p', turnId: 't', taskId: null, title: 'Run', detail: { kind: 'command', command: 'ls', cwd: null }, createdAt: at });
  });
  side.close();

  app = await startApp(config, overrides);
  expect(app.store.read.approval('ask')?.status).toBe('expired');
  expect(app.store.read.turn('t')?.state).toBe('interrupted');
  expect(app.store.read.session('s')?.tokenHash).toBeNull();
  // The index of the project starts by itself, a moment later.
  const recovered = app.store.read.events(0, 100).filter(event => event.type !== 'brain.updated');
  expect(recovered.map(event => event.type)).toEqual(['approval.resolved', 'turn.ended', 'account.updated', 'recovery.finished']);
  const { port } = app;
  const browser = await pairLocal(app);
  expect(await browser.ask('decideApproval', { params: { id: 'ask' }, body: { decision: 'allow' } })).toMatchObject({ status: 409 });
  expect(port).toBeGreaterThan(0);
});
