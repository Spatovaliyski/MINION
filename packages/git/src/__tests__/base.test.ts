import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitPort, Sha } from '@orc/contracts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: GitPort;
let to: Sha;
beforeEach(async () => {
  f = createFixture();
  git = f.git();
  await git.addWorktree(f.repo, f.tree('t1'), 'orc/t1', f.base);
  f.put(f.tree('t1'), { 'a.txt': 'merged\n', 'нов/файл.txt': 'new\n' });
  to = (await git.commitAll(f.tree('t1'), 'work'))!;
});
afterEach(() => f.clean());

const forward = () => git.fastForward(f.repo, 'main', f.base, to);

describe('fastForward with the base checked out', () => {
  it('updates the files and the branch, and can be repeated', async () => {
    expect(await forward()).toEqual({ ok: true });
    expect(f.read(f.repo, 'a.txt')).toBe('merged\n');
    expect(await git.status(f.repo)).toEqual({ dirty: [] });
    expect(await forward()).toEqual({ ok: true });
  });
  it('keeps uncommitted work in other files, staged or not', async () => {
    f.put(f.repo, { 'src/b.txt': 'mine\n', 'staged.txt': 'mine\n' });
    f.raw(f.repo, 'add', 'staged.txt');
    expect(await forward()).toEqual({ ok: true });
    expect([f.read(f.repo, 'a.txt'), f.read(f.repo, 'src/b.txt')]).toEqual(['merged\n', 'mine\n']);
    expect(f.raw(f.repo, 'status', '--porcelain')).toBe(' M src/b.txt\nA  staged.txt'.trimEnd());
  });
  it('names overlapping files and changes nothing', async () => {
    f.put(f.repo, { 'a.txt': 'mine\n', 'нов/файл.txt': 'mine\n', 'src/b.txt': 'mine\n' });
    const before = f.raw(f.repo, 'status', '--porcelain');
    const result = await forward();
    expect(result).toMatchObject({ ok: false, why: 'dirty_checkout', files: ['a.txt', 'нов/файл.txt'] });
    expect(path.resolve((result as { checkout: string }).checkout)).toBe(f.repo);
    expect(await git.head(f.repo, 'main')).toBe(f.base);
    expect(f.raw(f.repo, 'status', '--porcelain')).toBe(before);
    expect(f.read(f.repo, 'a.txt')).toBe('mine\n');
  });
  it('never replaces an ignored file of the owner', async () => {
    f.put(f.tree('t1'), { '.env': 'agent' });
    f.raw(f.tree('t1'), 'add', '-f', '.env');
    const sha = (await git.commitAll(f.tree('t1'), 'env'))!;
    f.put(f.repo, { '.env': 'secret' });
    expect(await git.fastForward(f.repo, 'main', f.base, sha)).toMatchObject({ why: 'dirty_checkout', files: ['.env'] });
    expect(f.read(f.repo, '.env')).toBe('secret');
  });
  it('reports a folder in the way of a file', async () => {
    f.put(f.repo, { 'нов/файл.txt/mine.txt': 'mine' });
    expect(await forward()).toMatchObject({ why: 'dirty_checkout', files: [expect.stringContaining('нов/файл.txt')] });
    expect(f.read(f.repo, 'нов/файл.txt/mine.txt')).toBe('mine');
  });
  it('waits while the owner is in the middle of a merge', async () => {
    f.raw(f.repo, 'branch', 'side');
    f.commit(f.repo, { 'src/b.txt': 'main\n' });
    f.raw(f.repo, 'switch', '-q', 'side');
    f.commit(f.repo, { 'src/b.txt': 'side\n' });
    expect(() => f.raw(f.repo, 'merge', '-q', 'main')).toThrow();
    const side = await git.head(f.repo);
    await git.mergeBaseInto(f.tree('t1'), side);
    const next = await git.head(f.tree('t1'));
    expect(await git.fastForward(f.repo, 'side', side, next)).toMatchObject({ why: 'dirty_checkout', files: ['src/b.txt'] });
    expect(f.read(f.repo, 'src/b.txt')).toContain('<<<<<<<');
  });
  it('reports a base that moved', async () => {
    const actual = f.commit(f.repo, { 'c.txt': 'c' });
    expect(await forward()).toEqual({ ok: false, why: 'base_moved', actual });
  });
  it.runIf(process.platform === 'win32')('undoes a half-finished update when a program holds a file open', async () => {
    // Repeated, because a virus scanner may still have the new file open.
    const script = `while(!$f){try{$f=[IO.File]::Open('${path.join(f.repo, 'src/b.txt')}','Open','Read','None')}catch{Start-Sleep -Milliseconds 50}}; 'held'; Start-Sleep 60`;
    f.put(f.tree('t1'), { 'src/b.txt': 'merged\n' });
    to = (await git.commitAll(f.tree('t1'), 'more'))!;
    // Right after a commit Git compares contents instead of times, can't read the file and calls it changed.
    await sleep(1100);
    f.raw(f.repo, 'status');
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const gone = new Promise(resolve => holder.once('exit', resolve));
    try {
      await new Promise(resolve => holder.stdout.once('data', resolve));
      expect(await codeOf(forward())).toBe('busy');
      expect(await git.head(f.repo, 'main')).toBe(f.base);
      expect(f.read(f.repo, 'a.txt')).toBe('one\ntwo\nthree\n');
      expect(existsSync(path.join(f.repo, 'нов/файл.txt'))).toBe(false);
    } finally {
      holder.kill();
      await gone;
    }
    expect(await git.status(f.repo)).toEqual({ dirty: [] });
    expect(await forward()).toEqual({ ok: true });
    expect(await git.status(f.repo)).toEqual({ dirty: [] });
  });
});

describe('fastForward with the base not checked out', () => {
  beforeEach(() => void f.raw(f.repo, 'switch', '-q', '-c', 'elsewhere'));

  it('moves only the branch', async () => {
    f.put(f.repo, { 'a.txt': 'mine\n' });
    expect(await forward()).toEqual({ ok: true });
    expect(await git.head(f.repo, 'main')).toBe(to);
    expect(await git.head(f.repo)).toBe(f.base);
    expect(f.read(f.repo, 'a.txt')).toBe('mine\n');
  });
  it('reports a base that moved', async () => {
    const actual = f.commit(f.repo, { 'c.txt': 'c' });
    f.raw(f.repo, 'branch', '-f', 'main', actual);
    expect(await forward()).toEqual({ ok: false, why: 'base_moved', actual });
  });
  it('never goes backwards or sideways', async () => {
    const other = f.commit(f.repo, { 'c.txt': 'c' });
    f.raw(f.repo, 'branch', '-f', 'main', other);
    expect(await codeOf(git.fastForward(f.repo, 'main', other, to))).toBe('invalid');
    expect(await codeOf(git.fastForward(f.repo, 'main', other, f.base))).toBe('invalid');
    expect(await codeOf(git.fastForward(f.repo, 'gone', f.base, to))).toBe('not_found');
    expect(await git.head(f.repo, 'main')).toBe(other);
  });
  it('uses another worktree that has it checked out', async () => {
    f.raw(f.repo, 'worktree', 'add', '-q', f.tree('main copy'), 'main');
    expect(await forward()).toEqual({ ok: true });
    expect(f.read(f.tree('main copy'), 'a.txt')).toBe('merged\n');
    expect(await git.status(f.tree('main copy'))).toEqual({ dirty: [] });
  });
  it('ignores such a worktree once its folder is gone, unless it is locked', async () => {
    f.raw(f.repo, 'worktree', 'add', '-q', f.tree('m'), 'main');
    rmSync(f.tree('m'), { recursive: true });
    f.raw(f.repo, 'worktree', 'lock', f.tree('m'));
    expect(await codeOf(forward())).toBe('conflict');
    f.raw(f.repo, 'worktree', 'unlock', f.tree('m'));
    expect(await forward()).toEqual({ ok: true });
  });
});

describe('fastForward beside another detached worktree', () => {
  const check = () => f.tree('check');

  it('goes on when that folder has lost its link to Git', async () => {
    await git.addCheckWorktree(f.repo, check(), f.base);
    rmSync(path.join(check(), '.git'));
    expect(await forward()).toEqual({ ok: true });
    expect(await git.head(f.repo, 'main')).toBe(to);
  });
  it.runIf(process.platform === 'win32')('goes on when a program in that folder has stopped its deletion half way', async () => {
    await git.addCheckWorktree(f.repo, check(), f.base);
    const program = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 30000)'], { cwd: path.join(check(), 'src'), stdio: ['ignore', 'pipe', 'ignore'] });
    const gone = new Promise(resolve => program.once('exit', resolve));
    try {
      await new Promise(resolve => program.stdout.once('data', resolve));
      // The daemon deletes the files in place, before Git forgets the worktree.
      expect(() => rmSync(check(), { recursive: true, force: true })).toThrow();
      expect([existsSync(check()), existsSync(path.join(check(), '.git'))]).toEqual([true, false]);
      expect(await forward()).toEqual({ ok: true });
    } finally {
      program.kill();
      await gone;
    }
  });

  describe('in which the base is being rebased', () => {
    /** Stops at a conflict. Answers with a merge that would fit if nobody was rebasing. */
    const rebase = async (option: string): Promise<() => ReturnType<typeof forward>> => {
      f.raw(f.repo, 'switch', '-q', '-c', 'elsewhere');
      f.commit(f.repo, { 'a.txt': 'elsewhere\n' });
      f.raw(f.repo, 'worktree', 'add', '-q', f.tree('m'), 'main');
      const from = f.commit(f.tree('m'), { 'a.txt': 'main\n' });
      await git.addWorktree(f.repo, f.tree('n'), 'next', from);
      const next = f.commit(f.tree('n'), { 'n.txt': 'n' });
      expect(() => f.raw(f.tree('m'), 'rebase', option, 'elsewhere')).toThrow();
      return () => git.fastForward(f.repo, 'main', from, next);
    };

    it.each(['--merge', '--apply'])('stops until that is over, with %s', async option => {
      const merge = await rebase(option);
      const result = await merge();
      expect(result).toMatchObject({ ok: false, why: 'dirty_checkout', files: ['a.txt'] });
      expect(path.resolve((result as { checkout: string }).checkout)).toBe(f.tree('m'));
      f.raw(f.tree('m'), 'rebase', '--abort');
      expect(await merge()).toEqual({ ok: true });
    });
    it('stops also when that folder has lost its link to Git, but only for that branch', async () => {
      const merge = await rebase('--merge');
      const before = await git.head(f.repo, 'main');
      rmSync(path.join(f.tree('m'), '.git'));
      await expect(merge()).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('is being rebased') });
      expect(await git.head(f.repo, 'main')).toBe(before);
      f.raw(f.repo, 'branch', 'other', f.base);
      expect(await git.fastForward(f.repo, 'other', f.base, to)).toEqual({ ok: true });
    });
  });

  it('reports what it could not find out, instead of going on', async () => {
    await git.addCheckWorktree(f.repo, check(), f.base);
    const broken = f.git({
      platform: {
        ...f.platform,
        exec: async (exe, args, options) => {
          const result = await f.platform.exec(exe, args, options);
          return args.includes('--git-common-dir') && !args.includes('--show-toplevel') ? { ...result, code: 128, stderr: 'fatal: not a git repository' } : result;
        },
      },
    });
    expect(await codeOf(broken.fastForward(f.repo, 'main', f.base, to))).toBe('internal');
    // A folder in place of the file can't be read on any system.
    mkdirSync(path.join(f.repo, '.git/worktrees/check/rebase-merge/head-name'), { recursive: true });
    await expect(forward()).rejects.toMatchObject({ code: 'busy', message: expect.stringContaining('head-name') });
    expect(await git.head(f.repo, 'main')).toBe(f.base);
  });
});

describe('history', () => {
  it('answers questions about ancestors', async () => {
    const other = f.commit(f.repo, { 'c.txt': 'c' });
    expect(await git.isAncestor(f.repo, f.base, to)).toBe(true);
    expect(await git.isAncestor(f.repo, other, to)).toBe(false);
    expect(await git.isAncestor(f.repo, to, to)).toBe(true);
    expect(await git.mergeBase(f.repo, other, to)).toBe(f.base);
    f.raw(f.repo, 'checkout', '-q', '--orphan', 'alone');
    const alone = f.commit(f.repo, { 'z.txt': 'z' });
    expect(await git.mergeBase(f.repo, alone, to)).toBeNull();
    expect(await codeOf(git.isAncestor(f.repo, 'f'.repeat(40), to))).toBe('internal');
  });
  it('lists commits, newest first', async () => {
    f.put(f.tree('t1'), { 'a.txt': '2' });
    const second = (await git.commitAll(f.tree('t1'), 'Втора промяна\n\nbody'))!;
    expect(await git.log(f.repo, f.base, second, 10)).toEqual([{ sha: second, subject: 'Втора промяна' }, { sha: to, subject: 'work' }]);
    expect(await git.log(f.repo, f.base, second, 1)).toHaveLength(1);
    expect(await git.log(f.repo, f.base, second, 0)).toEqual([]);
  });
});
