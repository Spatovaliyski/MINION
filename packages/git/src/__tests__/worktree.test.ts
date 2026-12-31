import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitPort } from '@orc/contracts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: GitPort;
beforeEach(() => {
  f = createFixture();
  git = f.git({ removeWaitMs: 300 });
});
afterEach(() => f.clean());

describe('inspect, head and readFileAt', () => {
  it('finds the repository from a subfolder and lists its branches', async () => {
    f.raw(f.repo, 'branch', 'фича/x');
    const root = f.repo.replaceAll('\\', '/');
    expect(await git.inspect(path.join(f.repo, 'src'))).toEqual({ root, currentBranch: 'main', branches: ['main', 'фича/x'] });
    f.raw(f.repo, 'checkout', '-q', '--detach');
    expect((await git.inspect(f.repo))?.currentBranch).toBeNull();
  });
  it('answers null outside a repository', async () => {
    expect(await git.inspect(f.top)).toBeNull();
    expect(await git.inspect(path.join(f.top, 'missing'))).toBeNull();
    f.raw(f.top, 'init', '-q', '--bare', 'bare.git');
    expect(await git.inspect(path.join(f.top, 'bare.git'))).toBeNull();
  });
  it('handles a repository without commits', async () => {
    const empty = path.join(f.top, 'empty');
    mkdirSync(empty);
    f.raw(empty, 'init', '-q', '-b', 'trunk');
    expect(await git.inspect(empty)).toMatchObject({ currentBranch: 'trunk', branches: [] });
    expect(await codeOf(git.head(empty))).toBe('not_found');
  });
  it('prefers a branch over a tag of the same name', async () => {
    const other = f.commit(f.repo, { 'c.txt': 'c' });
    f.raw(f.repo, 'tag', 'main', f.base);
    expect(await git.head(f.repo, 'main')).toBe(other);
    expect(await git.head(f.repo)).toBe(other);
    expect(await git.head(f.repo, f.base)).toBe(f.base);
    expect(await codeOf(git.head(f.repo, 'nope'))).toBe('not_found');
    expect(await codeOf(git.head(f.repo, '--all'))).toBe('invalid');
  });
  it('refuses a subfolder, where Git would silently use the surrounding repository', async () => {
    expect(await codeOf(git.head(path.join(f.repo, 'src')))).toBe('not_found');
    expect(await codeOf(git.commitAll(path.join(f.repo, 'src'), 'x'))).toBe('not_found');
  });
  it('reads a file at a commit, not from the folder', async () => {
    const sha = f.commit(f.repo, { 'папка/ф [1].json': '{"é":1}\r\n' });
    f.put(f.repo, { 'папка/ф [1].json': 'changed' });
    expect(await git.readFileAt(f.repo, sha, 'папка/ф [1].json')).toBe('{"é":1}\r\n');
    expect(await git.readFileAt(f.repo, f.base, 'папка/ф [1].json')).toBeNull();
    expect(await git.readFileAt(f.repo, sha, 'папка')).toBeNull();
    expect(await codeOf(git.readFileAt(f.repo, 'f'.repeat(40), 'a.txt'))).toBe('internal');
    expect(await codeOf(git.readFileAt(f.repo, 'main', 'a.txt'))).toBe('invalid');
  });
  it('says so when Git is missing', async () => {
    const missing = f.git({ gitPath: () => path.join(f.top, 'no-git.exe') });
    expect(await codeOf(missing.head(f.repo))).toBe('unavailable');
  });
});

describe('addWorktree', () => {
  it('creates the branch at the base and can be repeated', async () => {
    const dir = f.tree('t 1');
    f.commit(f.repo, { 'later.txt': 'x' });
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(await git.head(dir)).toBe(f.base);
    expect(f.raw(dir, 'branch', '--show-current')).toBe('orc/t1');
    f.put(dir, { 'new.txt': 'work' });
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(f.read(dir, 'new.txt')).toBe('work');
    expect(await codeOf(git.addWorktree(f.repo, dir, 'orc/other', f.base))).toBe('conflict');
    expect(await codeOf(git.addWorktree(f.repo, f.tree('t2'), 'orc/t1', f.base))).toBe('conflict');
  });
  it('reuses a branch with its commits', async () => {
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    f.put(dir, { 'new.txt': 'work' });
    const sha = await git.commitAll(dir, 'work');
    expect(await git.removeWorktree(f.repo, dir)).toEqual({ removed: true, dirty: false });
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(await git.head(dir)).toBe(sha);
  });
  it('recovers from a folder that is gone and from a checkout that never finished', async () => {
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    rmSync(dir, { recursive: true });
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(existsSync(path.join(dir, 'a.txt'))).toBe(true);
    rmSync(path.join(dir, 'a.txt'));
    writeFileSync(path.join(f.repo, '.git/worktrees/t1/locked'), 'initializing');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect(existsSync(path.join(f.repo, '.git/worktrees/t1/locked'))).toBe(false);
  });
  it('refuses the project folder and a link, which could lead anywhere', async () => {
    expect(await codeOf(git.addWorktree(f.repo, f.repo, 'main', f.base))).toBe('conflict');
    mkdirSync(f.tree('elsewhere'), { recursive: true });
    symlinkSync(f.tree('elsewhere'), f.tree('t1'), 'junction');
    expect(await codeOf(git.addWorktree(f.repo, f.tree('t1'), 'orc/t1', f.base))).toBe('invalid');
    expect(await codeOf(git.head(f.repo, 'orc/t1'))).toBe('not_found');
  });
  it('leaves no branch behind when it fails', async () => {
    f.put(f.tree('t1'), { 'in-the-way.txt': 'x' });
    expect(await codeOf(git.addWorktree(f.repo, f.tree('t1'), 'orc/t1', f.base))).toBe('internal');
    expect(await codeOf(git.head(f.repo, 'orc/t1'))).toBe('not_found');
    expect(f.read(f.tree('t1'), 'in-the-way.txt')).toBe('x');
  });
  it('handles paths beyond 260 characters', async () => {
    const deep = `${Array.from({ length: 12 }, (_, i) => `${i}-${'d'.repeat(24)}`).join('/')}/file.txt`;
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    f.put(dir, { [deep]: 'deep' });
    const sha = await git.commitAll(dir, 'deep');
    expect(await git.removeWorktree(f.repo, dir)).toEqual({ removed: true, dirty: false });
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(f.read(dir, deep)).toBe('deep');
    expect(await git.readFileAt(f.repo, sha!, deep)).toBe('deep');
  });
});

describe('removeWorktree', () => {
  const dir = () => f.tree('t1');
  beforeEach(() => git.addWorktree(f.repo, dir(), 'orc/t1', f.base));

  it('keeps uncommitted work and the branch, but not ignored files', async () => {
    f.put(dir(), { 'new.txt': 'work' });
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: false, dirty: true });
    expect(f.read(dir(), 'new.txt')).toBe('work');
    rmSync(path.join(dir(), 'new.txt'));
    f.put(dir(), { 'node_modules/x/index.js': '' });
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: true, dirty: false });
    expect(existsSync(dir())).toBe(false);
    expect(await git.head(f.repo, 'orc/t1')).toBe(f.base);
    expect(f.raw(f.repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: true, dirty: false });
  });
  it('sees changes that were hidden in the index', async () => {
    f.raw(dir(), 'update-index', '--assume-unchanged', 'a.txt');
    f.raw(dir(), 'update-index', '--skip-worktree', 'src/b.txt');
    f.put(dir(), { 'a.txt': 'hidden', 'src/b.txt': 'hidden' });
    expect(f.raw(dir(), 'status', '--porcelain')).toBe('');
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: false, dirty: true });
    const sha = await git.commitAll(dir(), 'found');
    expect(await git.readFileAt(f.repo, sha!, 'src/b.txt')).toBe('hidden');
  });
  it('keeps commits that belong to no branch', async () => {
    f.raw(dir(), 'checkout', '-q', '--detach');
    f.put(dir(), { 'new.txt': 'work' });
    await git.commitAll(dir(), 'loose');
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: false, dirty: true });
    f.raw(dir(), 'branch', 'kept');
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: true, dirty: false });
  });
  it('finishes an earlier attempt that stopped half way', async () => {
    renameSync(dir(), `${dir()}.removing`);
    expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: true, dirty: false });
    expect(existsSync(`${dir()}.removing`)).toBe(false);
    expect(f.raw(f.repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });
  it('refuses a link to a worktree, which it would delete in its real place', async () => {
    f.put(dir(), { '.env': 'KEY=1' });
    symlinkSync(dir(), f.tree('link'), 'junction');
    expect(await codeOf(git.removeWorktree(f.repo, f.tree('link')))).toBe('invalid');
    expect(f.read(dir(), '.env')).toBe('KEY=1');
  });
  it('refuses the project folder, other folders and locked worktrees', async () => {
    expect(await codeOf(git.removeWorktree(f.repo, f.repo))).toBe('invalid');
    mkdirSync(f.tree('stranger'));
    expect(await codeOf(git.removeWorktree(f.repo, f.tree('stranger')))).toBe('invalid');
    f.raw(f.repo, 'worktree', 'lock', dir());
    expect(await codeOf(git.removeWorktree(f.repo, dir()))).toBe('conflict');
    expect(existsSync(path.join(f.repo, 'a.txt')) && existsSync(f.tree('stranger')) && existsSync(dir())).toBe(true);
  });
  it.runIf(process.platform === 'win32')('waits for a program in the folder, and deletes nothing if it stays', async () => {
    const program = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 30000)'], { cwd: dir(), stdio: ['ignore', 'pipe', 'ignore'] });
    const gone = new Promise(resolve => program.once('exit', resolve));
    try {
      await new Promise(resolve => program.stdout.once('data', resolve));
      expect(await git.removeWorktree(f.repo, dir())).toEqual({ removed: false, dirty: false });
      expect(await git.status(dir())).toEqual({ dirty: [] });
      const removal = f.git({ removeWaitMs: 8000 }).removeWorktree(f.repo, dir());
      setTimeout(() => program.kill(), 500);
      expect(await removal).toEqual({ removed: true, dirty: false });
    } finally {
      program.kill();
      await gone;
    }
  });
});
