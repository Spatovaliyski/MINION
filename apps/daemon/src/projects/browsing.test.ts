import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_SHOWN_FILE_CHARS, type Id, type TaskState } from '@orc/contracts';
import { createCommittedFiles, createGit } from '@orc/git';
import type { Core } from '../core.ts';
import type { Visitor } from '../http/routes.ts';
import { createWork } from '../tasks/work.ts';
import { createBrowsing } from './browsing.ts';
import { createFileSearch } from './searching.ts';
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
    // Two at once: only the one that arrives first has seen what is there, and that can be either. Its text stays.
    const texts = ['first\n', 'second\n'];
    const both = await Promise.all(texts.map(text => codeOf(save('b.ts', text, hashOf('of an agent\n')))));
    expect(both.toSorted()).toEqual(['no error', 'stale']);
    const winner = texts[both.indexOf('no error')]!;
    expect(readFileSync(path.join(repo, 'b.ts'), 'utf8')).toBe(winner);
    await save('b.ts', FILES['b.ts']!, hashOf(winner));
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

describe('making and renaming', () => {
  const make = (name: string, taskId?: Id) => bench.browser.call('makeFile', { params: { id }, body: { path: name, taskId } });
  const rename = (name: string, next: string, taskId?: Id) => bench.browser.call('renameFile', { params: { id }, body: { path: name, name: next, taskId } });
  const status = async (folder: string) => (await git(folder, 'status', '--porcelain', '-uall')).split('\n').filter(Boolean).toSorted();

  it('makes an empty file with its folders, and renames files and folders with all that is in them', async () => {
    const { taskId, dir } = await taskWithFolder();
    const made = await make('src/new/one.ts', taskId);
    expect(made).toMatchObject({ path: 'src/new/one.ts', tree: { source: 'task', canChange: true } });
    expect(made.tree.changed).toEqual(['src/new/one.ts']);
    expect(readFileSync(path.join(dir, 'src/new/one.ts'), 'utf8')).toBe('');

    expect((await rename('b.ts', 'c.ts', taskId)).tree.paths).toEqual(expect.arrayContaining(['c.ts']));
    expect([readFileSync(path.join(dir, 'c.ts'), 'utf8'), existsSync(path.join(dir, 'b.ts'))]).toEqual([FILES['b.ts'], false]);
    // Only other capital letters, which is the same file for some disks.
    expect((await rename('c.ts', 'C.ts', taskId)).path).toBe('C.ts');
    expect(readdirSync(dir)).toContain('C.ts');
    const { path: folder, tree } = await rename('src', 'lib', taskId);
    expect([folder, tree.paths.filter(name => /^(src|lib)/.test(name)).toSorted()]).toEqual(['lib', ['lib/deep/c.ts', 'lib/new/one.ts']]);
    expect(await status(repo)).toEqual([]);
  });

  it('never touches what is there already', async () => {
    const { taskId, dir } = await taskWithFolder();
    for (const name of ['b.ts', 'src', 'src/deep/c.ts']) expect([name, await codeOf(make(name, taskId))]).toEqual([name, 'conflict']);
    expect(await codeOf(rename('b.ts', 'A.md', taskId))).toBe('conflict');
    expect(await codeOf(rename('src', 'config', taskId))).toBe('conflict');
    // Two at once for one name.
    const both = await Promise.all([codeOf(rename('b.ts', 'x.ts', taskId)), codeOf(rename('A.md', 'x.ts', taskId)), codeOf(make('x.ts', taskId))]);
    expect(both.toSorted()).toEqual(['conflict', 'conflict', 'no error']);
    for (const [name, text] of Object.entries({ 'config/credentials.json': '{"hunter2":1}' })) expect(readFileSync(path.join(dir, name), 'utf8')).toBe(text);
  });

  it('refuses names that lead out, into Git, or to where secrets are', async () => {
    const before = await status(repo);
    for (const name of ['../x.ts', 'src/../../x.ts', '/x.ts', 'C:/x.ts', 'src\\..\\x.ts', '.git/hooks/x', '.GIT/x', 'src/.git/config', 'GIT~1/x', '.git./x', 'x.ts:stream', 'x.ts.', 'x ', 'nul', 'src/COM1.txt', 'a//b', 'src/', '.env.local', '.ssh/config', 'b.ts/x']) {
      expect([name, await codeOf(make(name))]).toEqual([name, 'rule_broken']);
    }
    for (const name of ['../x.ts', 'src/x.ts', 'src\\x.ts', '.git', '.env', 'x.ts:y', 'con', '..', 'x.']) expect([name, await codeOf(rename('b.ts', name))]).toEqual([name, 'rule_broken']);
    for (const name of ['.env', 'config/credentials.json', 'link.ts']) expect([name, await codeOf(rename(name, 'seen.txt'))]).toEqual([name, 'rule_broken']);
    for (const name of ['.git', '.git/config', '../shop', '*.ts', ':/b.ts']) expect([name, ['not_found', 'invalid'].includes(await codeOf(rename(name, 'x')))]).toEqual([name, true]);
    expect(await status(repo)).toEqual(before);
    // A name is never an option.
    await make('--force');
    expect((await status(repo)).filter(line => !before.includes(line))).toEqual(['?? --force']);
    rmSync(path.join(repo, '--force'));
    await later();
  });

  it('undoes what Git would leave out', async () => {
    const { taskId, dir } = await taskWithFolder();
    put(dir, '.gitignore', '*.log\nbuilt/\n');
    expect(await codeOf(make('new/a.log', taskId))).toBe('rule_broken');
    expect(existsSync(path.join(dir, 'new'))).toBe(false);
    expect(await codeOf(rename('b.ts', 'b.log', taskId))).toBe('rule_broken');
    expect(await codeOf(rename('src', 'built', taskId))).toBe('rule_broken');
    expect(await status(dir)).toEqual(['?? .gitignore']);
  });

  it('follows no link that an agent puts on the way', async () => {
    const { taskId, dir } = await taskWithFolder();
    for (const target of [path.join(bench.dir, 'outside-make'), path.join(dir, 'moved')]) {
      put(target, 'c.ts', 'not yours');
      await later();
      await files(taskId);
      renameSync(path.join(dir, 'src/deep'), path.join(dir, 'src/kept'));
      symlinkSync(target, path.join(dir, 'src/deep'), 'junction');
      expect(await codeOf(make('src/deep/new.ts', taskId))).toBe('rule_broken');
      expect(await codeOf(rename('src/deep/c.ts', 'd.ts', taskId))).not.toBe('no error');
      expect(readdirSync(target)).toEqual(['c.ts']);
      rmSync(path.join(dir, 'src/deep'), { recursive: true });
      renameSync(path.join(dir, 'src/kept'), path.join(dir, 'src/deep'));
    }
  });

  it('does nothing for a phone, in what is being checked, or for another project', async () => {
    const { makeFile, renameFile } = fromElsewhere();
    await expect((async () => makeFile!({ params: { id }, body: { path: 'x.ts' } } as never, PHONE))()).rejects.toMatchObject({ code: 'rule_broken' });
    await expect((async () => renameFile!({ params: { id }, body: { path: 'b.ts', name: 'x.ts' } } as never, PHONE))()).rejects.toMatchObject({ code: 'rule_broken' });
    const { taskId, dir } = await taskWithFolder();
    bench.app.store.tx(w => w.applyTransition(taskId, w.task(taskId)!.state, { ...w.task(taskId)!, state: 'review' }, Date.now()));
    expect((await files(taskId)).canChange).toBe(false);
    expect([await codeOf(make('x.ts', taskId)), await codeOf(rename('b.ts', 'x.ts', taskId))]).toEqual(['rule_broken', 'rule_broken']);
    expect(await status(dir)).toEqual([]);
  });
});

describe('searching in files', () => {
  const search = (text: string, { taskId, matchCase = false, reader = randomUUID() as string }: { taskId?: Id; matchCase?: boolean; reader?: string } = {}) =>
    bench.browser.call('searchFiles', { params: { id }, query: { text, matchCase, reader, taskId } });
  const placesOf = ({ files: found }: Awaited<ReturnType<typeof search>>) => found.flatMap(({ path: name, lines }) => lines.map(({ line }) => `${name}:${line}`));

  it('finds a text with its line and what is around it, also in the work of a task', async () => {
    expect(await search('EXPORT const')).toEqual({ files: [{ path: 'b.ts', lines: [{ line: 1, before: '', match: 'export const', after: ' b = 1;' }], more: 0 }], cut: null, large: 1 });
    expect((await search('EXPORT const', { matchCase: true })).files).toEqual([]);
    expect(placesOf(await search('two'))).toEqual(['windows.txt:2']);

    const { taskId, dir } = await taskWithFolder();
    put(dir, 'new/made.ts', `first\n${'y'.repeat(500)}needle${'z'.repeat(500)}\n`);
    put(dir, '.gitignore', 'ignored/\n');
    put(dir, 'ignored/a.txt', 'needle');
    put(dir, 'pic2.bin', 'needle\0');
    put(dir, 'many.txt', 'a needle\n'.repeat(30));
    const found = await search('needle', { taskId });
    expect(found.files.map(({ path: name, lines, more }) => [name, lines.length, more])).toEqual([['many.txt', 20, 10], ['new/made.ts', 1, 0]]);
    const [line] = found.files[1]!.lines;
    expect([line!.line, line!.before.length, line!.after.length]).toEqual([2, 61, 201]);
    expect((await search('needle')).files).toEqual([]);
  });

  it('takes what is typed for nothing but text, and keeps secrets', async () => {
    for (const text of ['-O', '--open-files-in-pager=calc', '.*', '$(calc)', '"; calc', '\\b', '(', '[a-z]']) expect([text, (await search(text)).files]).toEqual([text, []]);
    for (const text of ['hunter2', KEY, KEY.slice(0, 12)]) expect((await search(text)).files).toEqual([]);
    expect(placesOf(await search('const key'))).toEqual(['src/deep/c.ts:1']);
    expect(JSON.stringify(await search('const key'))).not.toContain(KEY.slice(0, 12));
    expect(await codeOf(search('a\nb'))).toBe('invalid');
    const { searchFiles } = fromElsewhere();
    const query = { text: 'not committed', matchCase: false, reader: 'r' };
    put(repo, 'draft.txt', 'not committed');
    await later();
    expect(placesOf(await search('not committed'))).toEqual(['draft.txt:1']);
    expect(await searchFiles!({ params: { id }, query } as never, PHONE)).toMatchObject({ files: [] });
    rmSync(path.join(repo, 'draft.txt'));
    await later();
  });

  it('stops at a number and at a time, and when the same reader searches again', async () => {
    const some = Array.from({ length: 200 }, (_, index) => ({ path: `f${index}`, blob: 'x', size: 10 }));
    const close = vi.fn(async () => {});
    const open = (read: () => Promise<Uint8Array>) => ({ list: async () => some, open: async () => ({ read, close }) });
    const where = async () => ({ repo: '', sha: '' });
    const wanted = { text: 'hit', matchCase: true };
    const quick = open(async () => Buffer.from('hit\nhit\nhit'));
    expect(await createFileSearch(quick, { lines: 5, linesPerFile: 2, ms: 10_000 })('a', wanted, where)).toMatchObject({ cut: 'number', files: [{ more: 1 }, { more: 1 }, { more: 2 }] });
    const stuck = open(() => new Promise(() => {}));
    expect(await createFileSearch(stuck, { lines: 5, linesPerFile: 2, ms: 50 })('a', wanted, where)).toMatchObject({ cut: 'time', files: [] });

    const search = createFileSearch(stuck);
    const first = search('a', wanted, where);
    const other = search('b', wanted, where).catch((error: unknown) => error);
    const isOver = vi.fn();
    void other.then(isOver);
    await new Promise(resolve => setTimeout(resolve, 20));
    void search('a', wanted, where).catch(() => {});
    await expect(first).rejects.toMatchObject({ code: 'expired' });
    expect(isOver).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(3);
  });
});

it('says where a name is defined, and never in a file that holds secrets', async () => {
  await waitFor('the index', () => bench.app.store.read.brainStatus(id).sha !== null);
  const symbol = (name: string) => bench.browser.call('projectSymbol', { params: { id }, query: { name } });
  expect(await symbol('b')).toMatchObject([{ path: 'b.ts', line: 1 }]);
  expect(await symbol('nothing')).toEqual([]);
});
