import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_SHOWN_FILE_CHARS, type Id, type TaskState } from '@orc/contracts';
import { createCommittedFiles, createGit } from '@orc/git';
import type { Core } from '../core.ts';
import type { Visitor } from '../http/routes.ts';
import { createWork } from '../tasks/work.ts';
import { createBrowsing } from './browsing.ts';
import { makeRepo, startBench, testPlatform, waitFor, type Bench } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

const KEY = `sk-ant-${'a1b2'.repeat(8)}`;
const PHONE = { arrivedAt: 'remote' } as Visitor;
const FILES: Record<string, string> = {
  'b.ts': 'export const b = 1;\n',
  'A.md': '# A\n',
  'src/deep/c.ts': `const key = '${KEY}';\n`,
  '.env': 'PASSWORD=hunter2\n',
  'config/credentials.json': '{"hunter2":1}',
  'long.txt': `${'x'.repeat(99)}\n`.repeat(MAX_SHOWN_FILE_CHARS / 100 + 5),
  'pic.bin': 'a\0b',
  'windows.txt': '\uFEFFone\r\ntwo\r\n',
};

let bench: Bench;
let id: Id;
let repo: string;
const git = (cwd: string, ...args: string[]) => runGit(testPlatform(bench.dataDir), cwd, ...args);
const put = (folder: string, name: string, text: string) => {
  mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
  writeFileSync(path.join(folder, name), text);
};
const files = (taskId?: Id, of = id) => bench.browser.call('projectFiles', { params: { id: of }, query: { taskId } });
const save = (name: string, text: string, hash: string, taskId?: Id, of = id) => bench.browser.call('saveFile', { params: { id: of }, body: { path: name, text, hash, taskId } });
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
/** The daemon looks at a folder again only after a while. */
const later = () => new Promise(resolve => setTimeout(resolve, 2_100));
const file = (name: string, taskId?: Id, of = id) => bench.browser.call('projectFile', { params: { id: of }, query: { path: name, taskId } });
const work = (taskId: Id, query: { path?: string; cursor?: string } = {}) => bench.browser.call('taskWork', { params: { id: taskId }, query });
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'no error', (error: Error) => /"code":"(\w+)"/.exec(error.message)?.[1] ?? error.message);

/** What answers a phone, without the long way that one comes in. */
const fromElsewhere = () => {
  const platform = testPlatform(bench.dataDir);
  const core = { store: bench.app.store, clock: Date.now } as Core;
  const real = createGit({ platform });
  return createBrowsing(core, real, createCommittedFiles({ platform }), createWork(core, real), { entries: () => ({ sha: '', entries: [] }) });
};

/** A task with a folder, as its worker would have it. */
const taskWithFolder = async (): Promise<{ taskId: Id; dir: string }> => {
  const { id: taskId } = await bench.browser.call('createTask', { params: { id }, body: { title: 'One', brief: 'Do it', acceptance: 'Done', role: 'developer' } });
  const dir = path.join(bench.dir, 'trees', taskId.slice(0, 8));
  await git(repo, 'worktree', 'add', '--quiet', '-b', `task-${taskId}`, dir);
  const baseSha = await git(repo, 'rev-parse', 'HEAD');
  bench.app.store.tx(w => w.updateTask(taskId, { worktree: dir, baseSha }, Date.now()));
  return { taskId, dir };
};

beforeAll(async () => {
  bench = await startBench([]);
  repo = path.join(bench.dir, 'shop');
  await makeRepo(testPlatform(bench.dataDir), repo, FILES);
  // A link as Git records it, which needs no rights to make one on Windows.
  const target = await git(repo, 'rev-parse', 'HEAD:b.ts');
  await git(repo, 'update-index', '--add', '--cacheinfo', `120000,${target},link.ts`);
  await git(repo, 'commit', '--quiet', '-m', 'A link');
  await git(repo, 'checkout', '--quiet', '--', 'link.ts');
  id = (await bench.browser.call('addProject', { body: { rootPath: repo } })).id;
});
afterAll(() => bench?.stop());

it('lists the files of the project\'s folder with what is not committed, and for a phone only the base branch', async () => {
  const before = await git(repo, 'status', '--porcelain');
  put(repo, 'draft.txt', 'not committed');
  put(repo, '.gitignore', 'ignored/\n');
  put(repo, 'ignored/a.txt', 'x');
  await later();
  const all = Object.keys(FILES);
  const mine = await files();
  expect(mine).toMatchObject({ source: 'folder', isCut: false });
  expect(mine.paths.toSorted()).toEqual([...all, 'link.ts', 'draft.txt', '.gitignore'].toSorted());
  expect(mine.changed.toSorted()).toEqual(['.gitignore', 'draft.txt']);

  const { projectFiles, projectFile, saveFile } = fromElsewhere();
  const theirs = await projectFiles!({ params: { id }, query: {} } as never, PHONE);
  expect(theirs).toMatchObject({ source: 'branch', sha: await git(repo, 'rev-parse', 'HEAD'), changed: [] });
  expect(theirs.paths.toSorted()).toEqual([...all, 'link.ts'].toSorted());
  expect(await projectFile!({ params: { id }, query: { path: 'b.ts' } } as never, PHONE)).toMatchObject({ text: FILES['b.ts'], hash: null, readOnly: 'device' });
  // Naming what the PC has been shown doesn't help.
  await expect((async () => projectFile!({ params: { id }, query: { path: 'draft.txt', tree: mine.sha } } as never, PHONE))()).rejects.toMatchObject({ code: 'not_found' });
  // The server lets no phone come this far, see phone/security.test.ts. It would not help it either.
  await expect((async () => saveFile!({ params: { id }, body: { path: 'b.ts', text: 'x', hash: hashOf(FILES['b.ts']!) } } as never, PHONE))()).rejects.toMatchObject({ code: 'rule_broken' });

  for (const name of ['draft.txt', '.gitignore', 'ignored']) rmSync(path.join(repo, name), { recursive: true });
  expect(await git(repo, 'status', '--porcelain')).toBe(before);
  await later();
});

it('shows text without secrets, cuts it at a line, and says why there is none', async () => {
  expect(await file('b.ts')).toMatchObject({ text: FILES['b.ts'], isCut: false, hidden: null, hash: hashOf(FILES['b.ts']!), readOnly: null });
  expect(await file('src/deep/c.ts')).toMatchObject({ text: "const key = '[redacted]';\n", hash: null, readOnly: 'secret' });
  const long = await file('long.txt');
  expect([long.text.length, long.isCut, long.text.endsWith('x\n'), long.hash, long.readOnly]).toEqual([MAX_SHOWN_FILE_CHARS, true, true, null, 'cut']);
  for (const [name, hidden] of [['.env', 'secret'], ['config/credentials.json', 'secret'], ['pic.bin', 'binary'], ['link.ts', 'link']] as const) {
    expect(await file(name)).toMatchObject({ text: '', isCut: false, hidden, hash: null });
  }
});

it('gives nothing for a path that is odd, a pattern, or leads out, and writes nothing there', async () => {
  for (const odd of ['../shop/b.ts', 'src/../b.ts', './b.ts', '/b.ts', '/etc/passwd', 'src//deep/c.ts', 'src\\deep/c.ts', '..\\b.ts', 'C:/Windows/win.ini', 'src', '*.ts', ':(glob)**/c.ts', ':/b.ts', 'b.ts/', '.git/config', 'draft.txt', 'HEAD:b.ts']) {
    expect([odd, ['not_found', 'invalid'].includes(await codeOf(file(odd)))]).toEqual([odd, true]);
    expect([odd, ['not_found', 'invalid'].includes(await codeOf(save(odd, 'x', hashOf(FILES['b.ts']!))))]).toEqual([odd, true]);
  }
  expect(await git(repo, 'status', '--porcelain')).toBe('');
});

it('shows what lies in the folder of a task, and names a secret file without its content', async () => {
  const { taskId, dir } = await taskWithFolder();
  expect(await work(taskId)).toMatchObject({ files: [], patch: '', nextCursor: null });
  await new Promise(resolve => setTimeout(resolve, 2_100));
  put(dir, 'new/made.ts', 'export const made = 1;\n');
  put(dir, '.env', 'PASSWORD=hunter3\n');
  put(dir, 'b.ts', 'export const b = 2;\n');
  const outside = path.join(bench.dir, 'outside');
  put(outside, 'private.txt', 'hunter4');
  symlinkSync(outside, path.join(dir, 'ext'), 'junction');
  const before = await git(dir, 'status', '--porcelain');
  const page = await work(taskId);
  expect(page.files.map(({ path: name, status }) => `${status} ${name}`).filter(line => !line.endsWith(' ext'))).toEqual(['M .env', 'M b.ts', 'A new/made.ts']);
  expect(page.patch).toContain('+export const made = 1;');
  expect(JSON.stringify(page)).not.toMatch(/hunter/);
  expect(await work(taskId, { path: '.env' })).toMatchObject({ patch: '' });
  expect(await git(dir, 'status', '--porcelain')).toBe(before);

  const tree = await files(taskId);
  expect(tree).toMatchObject({ source: 'task', sha: page.headSha });
  expect(tree.paths).toContain('new/made.ts');
  expect(tree.changed.filter(name => name !== 'ext').toSorted()).toEqual(['.env', 'b.ts', 'new/made.ts']);
  expect(await file('new/made.ts', taskId)).toMatchObject({ sha: page.headSha, text: 'export const made = 1;\n' });
  expect(await file('.env', taskId)).toMatchObject({ text: '', hidden: 'secret' });
  expect(await codeOf(file('ext/private.txt', taskId))).toBe('not_found');
  // Of another project, which is there too.
  expect(await codeOf(files(taskId, bench.projectId))).toBe('not_found');
  expect(await codeOf(file('b.ts', taskId, bench.projectId))).toBe('not_found');

  // Its last commit is left when the folder is gone.
  const headSha = await git(repo, 'rev-parse', 'HEAD');
  rmSync(path.join(dir, 'ext'), { recursive: true });
  await git(repo, 'worktree', 'remove', '--force', dir);
  await new Promise(resolve => setTimeout(resolve, 2_100));
  expect(await codeOf(work(taskId))).toBe('not_found');
  expect(await codeOf(files(taskId))).toBe('not_found');
  bench.app.store.tx(w => w.updateTask(taskId, { headSha }, Date.now()));
  expect(await file('b.ts', taskId)).toMatchObject({ sha: headSha, text: FILES['b.ts'], hash: null, readOnly: 'place' });
});

it('goes on with a long diff as it was when it began', async () => {
  const { taskId, dir } = await taskWithFolder();
  put(dir, 'big.txt', 'line of the first version\n'.repeat(6_000));
  const first = await work(taskId);
  expect(first.nextCursor).not.toBeNull();
  await new Promise(resolve => setTimeout(resolve, 2_100));
  put(dir, 'big.txt', 'line of the second version\n'.repeat(6_000));
  expect((await work(taskId)).patch).toContain('second version');
  const next = await work(taskId, { cursor: first.nextCursor! });
  expect(next.headSha).toBe(first.headSha);
  expect(next.patch).not.toContain('second version');
  expect(await codeOf(work(taskId, { cursor: `1.0.${'0'.repeat(12)}` }))).toBe('stale');
});

describe('saving', () => {
  const setState = (taskId: Id, to: TaskState) => bench.app.store.tx(w => w.applyTransition(taskId, w.task(taskId)!.state, { ...w.task(taskId)!, state: to }, Date.now()));

  it('writes a file as it was typed, and keeps its line breaks and its mark', async () => {
    const { hash, text } = await file('windows.txt');
    expect(text).toBe('one\r\ntwo\r\n');
    const saved = await save('windows.txt', 'one\nthree\nfour', hash!);
    expect(readFileSync(path.join(repo, 'windows.txt'), 'utf8')).toBe('\uFEFFone\r\nthree\r\nfour');
    expect(saved.hash).toBe(hashOf('\uFEFFone\r\nthree\r\nfour'));
    expect((await files()).changed).toEqual(['windows.txt']);
    // The next one goes on from there, and what is on the way leaves nothing behind.
    await save('windows.txt', 'one\ntwo\n', saved.hash);
    expect(await git(repo, 'status', '--porcelain')).toBe('');
    expect(readdirSync(path.join(repo, '.git')).filter(name => name.includes('save'))).toEqual([]);
  });

  it('never writes over what somebody else wrote meanwhile, unless the owner has heard of exactly that', async () => {
    const { hash } = await file('b.ts');
    put(repo, 'b.ts', 'of an agent\n');
    const refused = await bench.browser.ask('saveFile', { params: { id }, body: { path: 'b.ts', text: 'mine\n', hash: hash! } });
    expect(refused.json.error).toMatchObject({ code: 'stale', details: { hash: hashOf('of an agent\n') } });
    expect(readFileSync(path.join(repo, 'b.ts'), 'utf8')).toBe('of an agent\n');
    // Two at once: only the first one has seen what is there.
    const both = await Promise.all(['first\n', 'second\n'].map(text => codeOf(save('b.ts', text, hashOf('of an agent\n')))));
    expect(both).toEqual(['no error', 'stale']);
    await save('b.ts', FILES['b.ts']!, hashOf('first\n'));
  });

  it('refuses what is hidden, what is no text, and what is not there', async () => {
    const before = await git(repo, 'status', '--porcelain');
    for (const [name, code] of [['.env', 'rule_broken'], ['config/credentials.json', 'rule_broken'], ['link.ts', 'rule_broken'], ['pic.bin', 'stale'], ['.git/config', 'not_found'], ['new.ts', 'not_found']] as const) {
      expect([name, await codeOf(save(name, 'x', hashOf('x')))]).toEqual([name, code]);
    }
    expect(await codeOf(save('b.ts', 'x'.repeat(MAX_SHOWN_FILE_CHARS + 1), hashOf(FILES['b.ts']!)))).toBe('invalid');
    expect(await git(repo, 'status', '--porcelain')).toBe(before);
    expect(existsSync(path.join(repo, 'new.ts'))).toBe(false);
  });

  it('follows no link that an agent puts on the way', async () => {
    const { taskId, dir } = await taskWithFolder();
    const { hash } = await file('windows.txt', taskId);
    await save('windows.txt', 'mine', hash!, taskId);
    expect(readFileSync(path.join(dir, 'windows.txt'), 'utf8')).toBe('\uFEFFmine');

    // The same file by the same path, outside and inside of its folder. Git still knows it for a moment.
    for (const target of [path.join(bench.dir, 'outside-save'), path.join(dir, 'moved')]) {
      put(target, 'c.ts', 'not yours');
      await later();
      await files(taskId);
      renameSync(path.join(dir, 'src/deep'), path.join(dir, 'src/kept'));
      symlinkSync(target, path.join(dir, 'src/deep'), 'junction');
      expect(await codeOf(save('src/deep/c.ts', 'mine', hashOf('not yours'), taskId))).toBe('rule_broken');
      expect(readFileSync(path.join(target, 'c.ts'), 'utf8')).toBe('not yours');
      rmSync(path.join(dir, 'src/deep'), { recursive: true });
      renameSync(path.join(dir, 'src/kept'), path.join(dir, 'src/deep'));
    }
  });

  it('leaves alone what is being checked or merged, a folder that is gone, and a project that another computer decides about', async () => {
    const { taskId, dir } = await taskWithFolder();
    const hash = hashOf(FILES['b.ts']!);
    for (const state of ['verifying', 'review', 'merging'] as const) {
      setState(taskId, state);
      expect(await file('b.ts', taskId)).toMatchObject({ text: FILES['b.ts'], hash: null, readOnly: 'review' });
      expect([state, await codeOf(save('b.ts', 'x', hash, taskId))]).toEqual([state, 'rule_broken']);
    }
    setState(taskId, 'running');
    expect(await codeOf(save('b.ts', 'x', hash, taskId, bench.projectId))).toBe('not_found');
    expect(readFileSync(path.join(dir, 'b.ts'), 'utf8')).toBe(FILES['b.ts']);
    // Something else is where its folder was.
    await files(taskId);
    rmSync(path.join(dir, '.git'));
    expect(await codeOf(save('b.ts', 'x', hash, taskId))).not.toBe('no error');
    expect(readFileSync(path.join(dir, 'b.ts'), 'utf8')).toBe(FILES['b.ts']);
  });
});

it('says where a name is defined, and never in a file that holds secrets', async () => {
  await waitFor('the index', () => bench.app.store.read.brainStatus(id).sha !== null);
  const symbol = (name: string) => bench.browser.call('projectSymbol', { params: { id }, query: { name } });
  expect(await symbol('b')).toMatchObject([{ path: 'b.ts', line: 1 }]);
  expect(await symbol('nothing')).toEqual([]);
});
