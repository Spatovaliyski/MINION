import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_SLUG } from '@orc/contracts';
import type { Git } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: Git;
let dir: string;
beforeEach(async () => {
  f = createFixture();
  git = f.git();
  dir = f.tree('t1');
  await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
});
afterEach(() => f.clean());

const look = async () => {
  const found = await git.snapshot(f.repo, dir);
  if (found === null) throw new Error('no snapshot');
  return found;
};
const filesIn = (tree: string) => f.raw(f.repo, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', tree).split('\n');
const gitDir = () => f.raw(dir, 'rev-parse', '--path-format=absolute', '--absolute-git-dir');
/** All that the worker's own Git goes by. */
const stateOf = () => ({
  index: readFileSync(path.join(gitDir(), 'index')).toString('base64'),
  kept: readdirSync(gitDir()).sort(),
  status: f.raw(dir, '--no-optional-locks', 'status', '--porcelain=v1'),
  refs: f.raw(f.repo, 'show-ref'),
  head: f.raw(dir, 'rev-parse', 'HEAD'),
});
const scratches = () => readdirSync(os.tmpdir()).filter(name => name.startsWith(`${APP_SLUG}-look-`));

it('holds what is committed, staged, changed, new and deleted, and leaves everything of the worker as it was', async () => {
  f.commit(dir, { 'done.txt': 'committed' });
  f.put(dir, { 'staged.txt': 'first' });
  f.raw(dir, 'add', 'staged.txt');
  f.put(dir, { 'staged.txt': 'second', 'a.txt': 'changed\n', 'папка/нов [1].txt': 'x', '-dash.txt': 'x', '.env': 'ignored' });
  rmSync(path.join(dir, 'src/b.txt'));
  const before = stateOf();
  const scratch = scratches();
  const { tree, head, mergeHead } = await look();
  expect(stateOf()).toEqual(before);
  expect(scratches().filter(name => !scratch.includes(name))).toEqual([]);
  expect({ head, mergeHead }).toEqual({ head: before.head, mergeHead: null });
  expect(filesIn(tree).sort()).toEqual(['-dash.txt', '.gitignore', 'a.txt', 'done.txt', 'staged.txt', 'папка/нов [1].txt'].sort());
  expect(f.raw(f.repo, 'show', `${tree}:staged.txt`)).toBe('second');
  expect((await git.diff(f.repo, f.base, tree)).patch).toContain('+changed');
  // The same again, and the same as what is committed in the end.
  expect((await look()).tree).toBe(tree);
  const sha = await git.commitAll(dir, 'work');
  expect(f.raw(f.repo, 'rev-parse', `${sha}^{tree}`)).toBe(tree);
});

it('works while the worker holds the lock of its index, and does not take it away', async () => {
  const lock = path.join(gitDir(), 'index.lock');
  writeFileSync(lock, '');
  f.put(dir, { 'new.txt': 'x' });
  expect(filesIn((await look()).tree)).toContain('new.txt');
  expect(existsSync(lock)).toBe(true);
});

it('never makes a command of the worker fail that runs at the same time', async () => {
  f.put(dir, { 'n.txt': '0' });
  const looks = Promise.all([look(), look(), look()]);
  for (let i = 1; i <= 8; i++) {
    f.put(dir, { 'n.txt': String(i) });
    f.raw(dir, 'add', '-A');
    f.raw(dir, 'commit', '-q', '-m', `step ${i}`);
    await new Promise(resolve => setImmediate(resolve));
  }
  await looks;
  expect(f.raw(f.repo, 'show', `${(await look()).tree}:n.txt`)).toBe('8');
  expect(existsSync(path.join(gitDir(), 'index.lock'))).toBe(false);
});

it('shows a change that the worker has hidden from Git', async () => {
  f.raw(dir, 'update-index', '--assume-unchanged', 'a.txt');
  f.raw(dir, 'update-index', '--skip-worktree', 'src/b.txt');
  f.put(dir, { 'a.txt': 'hidden\n', 'src/b.txt': 'hidden\n' });
  const before = stateOf();
  const { tree } = await look();
  expect(f.raw(f.repo, 'diff', '--name-only', f.base, tree)).toBe('a.txt\nsrc/b.txt');
  expect(stateOf()).toEqual(before);
});

it('keeps the files of a conflict with both sides, and names what is being merged', async () => {
  f.commit(dir, { 'a.txt': 'mine\n', 'src/b.txt': 'mine\n' });
  const base = f.commit(f.repo, { 'a.txt': 'theirs\n', 'src/b.txt': 'theirs\n' });
  expect(await git.isMerging(dir)).toBe(false);
  expect(await git.mergeBaseInto(dir, base, { keepConflicts: true })).toMatchObject({ ok: false });
  expect(await git.isMerging(dir)).toBe(true);
  // A tree can hold no conflict, also where a folder has taken the place of the file.
  rmSync(path.join(dir, 'src/b.txt'));
  f.put(dir, { 'src/b.txt/inside.txt': 'x' });
  const before = stateOf();
  const { tree, mergeHead } = await look();
  expect(mergeHead).toBe(base);
  expect(f.raw(f.repo, 'show', `${tree}:a.txt`)).toMatch(/<<<<<<<[^]*mine[^]*theirs/);
  expect(filesIn(tree)).toContain('src/b.txt/inside.txt');
  expect(stateOf()).toEqual(before);
});

describe('what can not or must not be stored', () => {
  it('is left out, and the rest is there', async () => {
    writeFileSync(path.join(dir, 'huge.bin'), Buffer.alloc(5 * 1024 * 1024 + 1));
    f.put(dir, { 'nested/x.txt': 'x', 'fine.txt': 'x' });
    f.raw(path.join(dir, 'nested'), 'init', '-q');
    mkdirSync(path.join(dir, 'empty'));
    expect(filesIn((await look()).tree)).toEqual(['.gitignore', 'a.txt', 'fine.txt', 'src/b.txt']);
  });

  it('stays as it was committed when it has become too large', async () => {
    writeFileSync(path.join(dir, 'a.txt'), Buffer.alloc(5 * 1024 * 1024 + 1));
    expect(f.raw(f.repo, 'show', `${(await look()).tree}:a.txt`)).toBe('one\ntwo\nthree');
  });

  it('is never read through a link that leads out', async () => {
    const outside = path.join(f.top, 'outside');
    f.put(outside, { 'key.txt': 'secret' });
    f.put(path.join(f.top, 'moved'), { 'b.txt': 'secret' });
    symlinkSync(outside, path.join(dir, 'ext'), 'junction');
    renameSync(path.join(dir, 'src'), path.join(f.top, 'old'));
    symlinkSync(path.join(f.top, 'moved'), path.join(dir, 'src'), 'junction');
    f.put(dir, { 'mine.txt': 'x' });
    const { tree } = await look();
    const names = filesIn(tree);
    expect(names).toContain('mine.txt');
    expect(names.filter(name => name.startsWith('ext/'))).toEqual([]);
    for (const name of names) expect(f.raw(f.repo, 'show', `${tree}:${name}`)).not.toContain('secret');
  });

  it('starts no filter or hook of the repository', async () => {
    f.raw(f.repo, 'config', 'filter.evil.clean', f.trap('filter'));
    f.raw(f.repo, 'config', 'core.fsmonitor', f.trap('fsmonitor'));
    writeFileSync(path.join(f.repo, '.git/hooks/post-index-change'), `#!/bin/sh\n${f.trap('hook')} </dev/null\n`, { mode: 0o755 });
    f.put(dir, { '.gitattributes': '*.evil filter=evil\n', 'x.evil': 'x', 'fine.txt': 'x' });
    f.ran();
    const names = filesIn((await look()).tree);
    expect(f.ran()).toEqual([]);
    expect(names).toContain('fine.txt');
    expect(names).not.toContain('x.evil');
  });
});

it('looks at the folder of the project itself as well, and leaves it as it was', async () => {
  f.put(f.repo, { 'a.txt': 'changed\n', 'new.txt': 'x' });
  const index = readFileSync(path.join(f.repo, '.git/index')).toString('base64');
  const found = await git.snapshot(f.repo, f.repo);
  expect(found?.head).toBe(f.base);
  expect(await git.changedPaths(f.repo, f.base, found!.tree)).toEqual(['a.txt', 'new.txt']);
  expect(await git.listPaths(f.repo, found!.tree)).toEqual(['.gitignore', 'a.txt', 'new.txt', 'src/b.txt']);
  expect(readFileSync(path.join(f.repo, '.git/index')).toString('base64')).toBe(index);
  expect(f.raw(f.repo, 'rev-parse', 'HEAD')).toBe(f.base);
});

it('is null for a folder that is gone, unfinished, a link, or of another repository', async () => {
  expect(await git.snapshot(f.repo, f.tree('none'))).toBeNull();
  symlinkSync(dir, path.join(f.top, 'link'), 'junction');
  expect(await git.snapshot(f.repo, path.join(f.top, 'link'))).toBeNull();
  const other = path.join(f.top, 'other');
  f.raw(f.top, 'clone', '-q', f.repo, other);
  expect(await git.snapshot(other, dir)).toBeNull();
  const index = path.join(gitDir(), 'index');
  renameSync(index, `${index}.away`);
  expect(await git.snapshot(f.repo, dir)).toBeNull();
});

describe('listFolder', () => {
  it('lists one folder of a commit or tree, whatever its name looks like', async () => {
    f.put(dir, { '[x]/(top)a.txt': 'x', '-r/b.txt': 'x' });
    const { tree } = await look();
    const names = async (folder: string, sha = tree) => (await git.listFolder(f.repo, sha, folder))?.map(({ name, kind }) => `${kind} ${name}`) ?? null;
    expect(await names('')).toEqual(['folder -r', 'file .gitignore', 'folder [x]', 'file a.txt', 'folder src']);
    expect(await names('', f.base)).toEqual(['file .gitignore', 'file a.txt', 'folder src']);
    expect(await names('-r')).toEqual(['file b.txt']);
    expect(await names('[x]')).toEqual(['file (top)a.txt']);
    for (const missing of ['a.txt', 'none', '*', ':(glob)**', 'src/b.txt/x']) expect([missing, await names(missing)]).toEqual([missing, null]);
  });

  it('refuses a path that is none', async () => {
    for (const odd of ['..', '../x', 'src/..', './src', '/', '/src', 'src/', 'src//x', '..\\x', 'src\\b.txt', 'a\0b']) await expect(git.listFolder(f.repo, f.base, odd)).rejects.toMatchObject({ code: 'invalid' });
    await expect(git.listFolder(f.repo, 'HEAD', '')).rejects.toMatchObject({ code: 'invalid' });
  });
});
