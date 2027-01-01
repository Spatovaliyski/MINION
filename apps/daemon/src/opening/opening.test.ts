import { mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { LOCAL_HOST_NAME, type Id, type OpenEntry } from '@orc/contracts';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { hashToken } from '../access/tokens.ts';
import { makeRepo, send, startBench, testPlatform, type Bench } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

/** Allowed in a name on Windows and on a Mac. */
const ODD = "tea & calc; $(id) %PATH% 'shop'";
let bench: Bench;
let odd: string;
let oddId: Id;
/** What would have been opened. Nothing is. */
let opened: unknown[] = [];

const git = (...args: string[]) => runGit(testPlatform(bench.dataDir), odd, ...args);
const look = (id: Id, taskId?: Id) => bench.browser.call('getOpening', { params: { id }, query: { taskId } });
const open = (id: Id, body: { entry: OpenEntry; taskId?: Id }) => bench.browser.ask('openProject', { params: { id }, body });
const codeOf = async (answer: ReturnType<typeof open>) => (await answer).json.error?.code;

beforeAll(async () => {
  bench = await startBench([], {
    platform: {
      findEditors: () => ['zed'],
      openFolder: async (folder, entry) => void opened.push([entry, folder]),
      openUrl: async url => void opened.push(url),
    },
  });
  odd = path.join(bench.dir, ODD);
  await makeRepo(testPlatform(bench.dataDir), odd);
  oddId = (await bench.browser.call('addProject', { body: { rootPath: odd } })).id;
});
beforeEach(() => void (opened = []));
afterAll(() => bench?.stop());

/** A task with a folder, as its worker would have it. */
const taskWithFolder = async (): Promise<{ id: Id; dir: string }> => {
  const { id } = await bench.browser.call('createTask', { params: { id: oddId }, body: { title: 'One', brief: 'Do it', acceptance: 'Done', role: 'developer' } });
  const dir = path.join(bench.dir, 'trees', `${ODD} ${id.slice(0, 8)}`);
  await git('worktree', 'add', '--quiet', '-b', `task-${id}`, dir);
  bench.app.store.tx(w => w.updateTask(id, { worktree: dir }, Date.now()));
  return { id, dir };
};

it('opens the folder of a project, whatever it is called', async () => {
  expect(await look(oddId)).toEqual({ hasFolder: true, editors: ['zed'], page: null, pageProblem: 'no_remote' });
  for (const entry of ['files', 'terminal', 'zed'] as const) expect((await open(oddId, { entry })).status).toBe(200);
  const { rootPath } = await bench.browser.call('getProject', { params: { id: oddId } });
  expect(path.basename(rootPath)).toBe(ODD);
  expect(opened).toEqual([['files', rootPath], ['terminal', rootPath], ['zed', rootPath]]);
});

it('opens the page of the remote without the sign-in that stands in it', async () => {
  expect(await codeOf(open(oddId, { entry: 'page' }))).toBe('rule_broken');
  await git('remote', 'add', 'origin', 'https://me:topsecret@github.com/me/shop.git');
  const view = await look(oddId);
  expect(view).toMatchObject({ page: { name: 'GitHub', address: 'github.com/me/shop' }, pageProblem: null });
  const answer = await open(oddId, { entry: 'page' });
  expect(opened).toEqual(['https://github.com/me/shop']);
  expect(JSON.stringify([view, answer])).not.toContain('topsecret');

  opened = [];
  for (const address of [`https://github.com/ghp_${'a1B2'.repeat(9)}/shop.git`, 'file:///C:/Windows', 'calculator:x']) {
    await git('remote', 'set-url', 'origin', address);
    expect(await look(oddId), address).toMatchObject({ page: null, pageProblem: 'no_address' });
    expect(await codeOf(open(oddId, { entry: 'page' })), address).toBe('rule_broken');
  }
  expect(opened).toEqual([]);
});

it('opens the folder of a task of this project only, while it has one', async () => {
  const { id: taskId, dir } = await taskWithFolder();
  expect(await look(oddId, taskId)).toEqual({ hasFolder: true, editors: ['zed'], page: null, pageProblem: null });
  expect((await open(oddId, { entry: 'terminal', taskId })).status).toBe(200);
  expect(opened).toEqual([['terminal', dir]]);

  opened = [];
  expect(await codeOf(open(bench.projectId, { entry: 'files', taskId }))).toBe('not_found');
  expect((await bench.browser.ask('getOpening', { params: { id: bench.projectId }, query: { taskId } })).status).toBe(404);
  expect(await codeOf(open(oddId, { entry: 'files', taskId: 'nobody' }))).toBe('not_found');

  // Another repository in the same place is not the task's folder any more.
  renameSync(dir, `${dir} moved`);
  expect(await look(oddId, taskId)).toMatchObject({ hasFolder: false });
  await makeRepo(testPlatform(bench.dataDir), dir);
  expect(await codeOf(open(oddId, { entry: 'files', taskId }))).toBe('rule_broken');
  bench.app.store.tx(w => w.updateTask(taskId, { worktree: null }, Date.now()));
  expect(await codeOf(open(oddId, { entry: 'files', taskId }))).toBe('rule_broken');
  expect(opened).toEqual([]);
});

it('takes nothing but ids and an entry it knows', async () => {
  const bodies = [{}, { entry: 'calc.exe' }, { entry: 'files', path: 'C:\\' }, { entry: 'page', url: 'https://evil.example' }, { entry: 'page', taskId: 't1' }, { entry: ['files'] }];
  for (const body of bodies) expect((await open(oddId, body as never)).status, JSON.stringify(body)).toBe(400);
  expect(await codeOf(open('nobody', { entry: 'files' }))).toBe('not_found');
  expect(opened).toEqual([]);
});

it('starts nothing for another device or another website', async () => {
  const { port, store } = bench.app;
  store.tx(w => w.createDevice({ id: 'phone', name: 'Phone', kind: 'remote', tokenHash: hashToken('phone-token'), createdAt: Date.now() }));
  const host = `${LOCAL_HOST_NAME}:${port}`;
  const origin = `http://${host}`;
  const change = { method: 'POST', path: `/api/projects/${oddId}/open`, host, origin, body: { entry: 'files' } };
  const phone = await send(port, { ...change, cookie: 'phone-token' });
  expect([phone.status, phone.json.error.code]).toEqual([403, 'forbidden']);
  expect((await send(port, { path: change.path, host, cookie: 'phone-token' })).status).toBe(403);
  expect((await send(port, change)).status).toBe(401);
  expect((await send(port, { ...change, origin: 'https://evil.example', cookie: bench.browser.token })).status).toBe(403);
  expect(opened).toEqual([]);
  expect((await send(port, { ...change, cookie: bench.browser.token })).status).toBe(200);
  expect(opened).toHaveLength(1);
});

// Last: the folder is gone after it.
it('says when the folder of a project is gone', async () => {
  const { rootPath } = await bench.browser.call('getProject', { params: { id: oddId } });
  renameSync(rootPath, `${rootPath} moved`);
  expect(await look(oddId)).toMatchObject({ hasFolder: false, page: null });
  // A plain folder of that name is not the project.
  mkdirSync(rootPath);
  for (const entry of ['files', 'terminal', 'zed', 'page'] as const) expect(await codeOf(open(oddId, { entry })), entry).toBe('rule_broken');
  expect(opened).toEqual([]);
});
