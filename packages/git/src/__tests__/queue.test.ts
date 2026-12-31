import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Sha } from '@orc/contracts';
import type { Git } from '../index.ts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

/** What the merge queue meets between a finished task and the base branch, also after a crash. */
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

const work = async (files: Record<string, string>): Promise<Sha> => {
  f.put(dir, files);
  return (await git.commitAll(dir, 'work', 'orc/t1'))!;
};
const merged = async (base: Sha): Promise<Sha> => {
  const result = await git.mergeBaseInto(dir, base);
  if (!result.ok) throw new Error(`Conflicts: ${result.conflicts.join(', ')}`);
  return result.sha;
};
const forward = (from: Sha, to: Sha) => git.fastForward(f.repo, 'main', from, to);

describe('renames', () => {
  it('follow an edit on the other side, and name the owner\'s file that is in the way', async () => {
    renameSync(path.join(dir, 'a.txt'), path.join(dir, 'z.txt'));
    await work({});
    const base = f.commit(f.repo, { 'a.txt': 'one\ntwo\nthree\nfour\n' });
    const sha = await merged(base);
    expect(f.read(dir, 'z.txt')).toBe('one\ntwo\nthree\nfour\n');
    f.put(f.repo, { 'a.txt': 'mine\n' });
    expect(await forward(base, sha)).toMatchObject({ why: 'dirty_checkout', files: ['a.txt'] });
  });
  it('that only change the case reach the owner\'s checkout', async () => {
    f.raw(dir, 'mv', 'a.txt', 'A.txt');
    await work({});
    const base = f.commit(f.repo, { 'c.txt': 'c' });
    expect(await forward(base, await merged(base))).toEqual({ ok: true });
    expect(await git.status(f.repo)).toEqual({ dirty: [] });
  });
});

describe('a file on one side and a folder on the other', () => {
  let base: Sha;
  beforeEach(async () => {
    rmSync(path.join(dir, 'src'), { recursive: true });
    await work({ src: 'a file' });
    base = f.commit(f.repo, { 'src/b.txt': 'changed\n' });
  });

  it('is undone completely', async () => {
    const before = await git.head(dir);
    expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: false, conflicts: ['src/b.txt', 'src~HEAD'] });
    expect([await git.status(dir), await git.head(dir), f.read(dir, 'src')]).toEqual([{ dirty: [] }, before, 'a file']);
    expect(await git.mergeBaseInto(dir, base)).toMatchObject({ ok: false });
  });
  it('can be resolved by a worker', async () => {
    expect(await git.mergeBaseInto(dir, base, { keepConflicts: true })).toMatchObject({ ok: false });
    rmSync(path.join(dir, 'src~HEAD'));
    const sha = (await git.commitAll(dir, 'resolved'))!;
    expect(f.raw(dir, 'ls-tree', '-r', '--name-only', sha).split('\n')).toEqual(['.gitignore', 'a.txt', 'src/b.txt']);
    expect(await forward(base, sha)).toEqual({ ok: true });
  });
});

it('takes a folder that a worker puts in place of a file in conflict', async () => {
  await work({ 'a.txt': 'ours\n' });
  const base = f.commit(f.repo, { 'a.txt': 'theirs\n' });
  expect(await git.mergeBaseInto(dir, base, { keepConflicts: true })).toEqual({ ok: false, conflicts: ['a.txt'] });
  rmSync(path.join(dir, 'a.txt'));
  f.put(dir, { 'a.txt/both.txt': 'both\n' });
  const sha = (await git.commitAll(dir, 'resolved'))!;
  expect(f.raw(dir, 'ls-tree', '-r', '--name-only', sha).split('\n')).toEqual(['.gitignore', 'a.txt/both.txt', 'src/b.txt']);
});

it.runIf(process.platform === 'win32')('undoes a merge that stopped because a program holds a file open', async () => {
  const before = await work({ 'mine.txt': 'x', 'a.txt': 'zero\none\ntwo\nthree\n' });
  const base = f.commit(f.repo, { 'a.txt': 'one\ntwo\nthree\nfour\n', 'new.txt': 'new\n', 'src/b.txt': 'new\n' });
  // Right after a commit Git compares contents instead of times, can't read the file and calls it changed.
  await sleep(1100);
  f.raw(dir, 'status');
  const script = `while(!$f){try{$f=[IO.File]::Open('${path.join(dir, 'src/b.txt')}','Open','Read','None')}catch{Start-Sleep -Milliseconds 50}}; 'held'; Start-Sleep 60`;
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const gone = new Promise(resolve => holder.once('exit', resolve));
  try {
    await new Promise(resolve => holder.stdout.once('data', resolve));
    expect(await codeOf(git.mergeBaseInto(dir, base, { keepConflicts: true }))).toBe('busy');
    expect([await git.head(dir), existsSync(path.join(dir, 'new.txt')), f.read(dir, 'a.txt')]).toEqual([before, false, 'zero\none\ntwo\nthree\n']);
  } finally {
    holder.kill();
    await gone;
  }
  expect(await git.status(dir)).toEqual({ dirty: [] });
  expect(await git.mergeBaseInto(dir, base)).toMatchObject({ ok: true });
});

describe('undoMerge', () => {
  it('starts again after a crash with the merge open', async () => {
    const before = await work({ 'a.txt': 'ours\n' });
    const base = f.commit(f.repo, { 'a.txt': 'theirs\n', 'new.txt': 'new\n' });
    const first = await git.mergeBaseInto(dir, base, { keepConflicts: true });
    expect(await codeOf(git.mergeBaseInto(dir, base, { keepConflicts: true }))).toBe('conflict');
    await git.undoMerge(dir, base);
    expect([await git.head(dir), await git.status(dir)]).toEqual([before, { dirty: [] }]);
    expect(await git.mergeBaseInto(dir, base, { keepConflicts: true })).toEqual(first);
  });
  it('starts again when Git was killed half way and noted nothing down', async () => {
    await work({ 'mine.txt': 'x' });
    const base = f.commit(f.repo, { 'a.txt': 'theirs\n', 'new.txt': 'new\n', 'src/b.txt': 'theirs\n' });
    f.put(dir, { 'a.txt': 'theirs\n', 'src/b.txt': 'thei', 'new.txt': 'new\n' });
    await git.undoMerge(dir, base);
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect(await git.mergeBaseInto(dir, base)).toMatchObject({ ok: true });
  });
  it('changes nothing when the merge was complete, and leaves files alone that no merge writes', async () => {
    await work({ 'mine.txt': 'x' });
    const base = f.commit(f.repo, { 'new.txt': 'new\n' });
    const sha = await merged(base);
    f.put(dir, { 'other.txt': 'from somewhere else' });
    await git.undoMerge(dir, base);
    expect([await git.head(dir), await git.status(dir)]).toEqual([sha, { dirty: ['other.txt'] }]);
    rmSync(path.join(dir, 'other.txt'));
    expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: true, sha });
  });
  it("refuses the owner's checkout", async () => {
    expect(await codeOf(git.undoMerge(f.repo, f.base))).toBe('invalid');
  });
});

describe('fastForward', () => {
  it('is done when the owner has already committed on top', async () => {
    const sha = await work({ 'mine.txt': 'x' });
    expect(await forward(f.base, sha)).toEqual({ ok: true });
    const top = f.commit(f.repo, { 'c.txt': 'c' });
    expect(await forward(f.base, sha)).toEqual({ ok: true });
    expect(await git.head(f.repo, 'main')).toBe(top);
  });
  it('waits while the owner rebases the base branch, which would fail at its end', async () => {
    const sha = await work({ 'mine.txt': 'x' });
    f.raw(f.repo, 'branch', 'side');
    const base = f.commit(f.repo, { 'a.txt': 'main\n' });
    f.raw(f.repo, 'switch', '-q', 'side');
    f.commit(f.repo, { 'a.txt': 'side\n' });
    f.raw(f.repo, 'switch', '-q', 'main');
    expect(() => f.raw(f.repo, 'rebase', 'side')).toThrow();
    const next = await merged(base);
    const result = await forward(base, next);
    expect(result).toMatchObject({ ok: false, why: 'dirty_checkout', files: ['a.txt'] });
    expect(path.resolve((result as { checkout: string }).checkout)).toBe(f.repo);
    expect(await git.head(f.repo, 'main')).toBe(base);

    f.put(f.repo, { 'a.txt': 'both\n' });
    f.raw(f.repo, 'add', '.');
    f.as({ GIT_EDITOR: ':' })(f.repo, 'rebase', '--continue');
    expect(await forward(base, next)).toMatchObject({ why: 'base_moved', actual: await git.head(f.repo, 'main') });
    expect(await git.isAncestor(f.repo, sha, next)).toBe(true);
  });
});

describe('submodules', () => {
  const lib = () => path.join(f.repo, 'lib');
  const bump = (text: string): Sha => {
    f.commit(lib(), { 'l.txt': text });
    return f.commit(f.repo, {});
  };
  let first: Sha;
  beforeEach(() => {
    mkdirSync(lib());
    f.raw(lib(), 'init', '-q');
    f.put(f.repo, { '.gitmodules': '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n' });
    first = bump('1');
  });

  it('move along with the base, and the owner\'s work in them stays', async () => {
    await merged(first);
    await work({ 'mine.txt': 'x' });
    const base = bump('2');
    const sha = await merged(base);
    f.put(lib(), { 'l.txt': 'mine' });
    expect(await forward(base, sha)).toEqual({ ok: true });
    expect(f.read(lib(), 'l.txt')).toBe('mine');
  });
  it('that both sides moved are named, with the way out', async () => {
    await merged(first);
    const old = f.raw(lib(), 'rev-parse', 'HEAD');
    const other = f.raw(lib(), 'commit-tree', '-m', 'other', 'HEAD^{tree}');
    f.raw(dir, 'update-index', '--cacheinfo', `160000,${other},lib`);
    await work({});
    const base = bump('2');
    expect(await git.mergeBaseInto(dir, base, { keepConflicts: true })).toEqual({ ok: false, conflicts: ['lib'] });
    expect(await git.commitAll(dir, 'x').catch((reason: unknown) => reason)).toMatchObject({ code: 'rule_broken', details: { submodules: ['lib'] } });
    f.raw(dir, 'update-index', '--cacheinfo', `160000,${old},lib`);
    const sha = (await git.commitAll(dir, 'x'))!;
    expect(f.raw(dir, 'ls-tree', sha, 'lib')).toContain(old);
    expect(await git.isAncestor(f.repo, base, sha)).toBe(true);
  });
});

it('merges and conflicts with a large file', async () => {
  const big = Buffer.alloc(8 * 1024 * 1024, 'x\n');
  writeFileSync(path.join(dir, 'big.txt'), big);
  await work({});
  writeFileSync(path.join(f.repo, 'big.txt'), Buffer.concat([Buffer.from('y\n'), big]));
  const base = f.commit(f.repo, {});
  expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: false, conflicts: ['big.txt'] });
  expect(await git.status(dir)).toEqual({ dirty: [] });
});
