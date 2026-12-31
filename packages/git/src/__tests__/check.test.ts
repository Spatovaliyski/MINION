import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Git } from '../index.ts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: Git;
let dir: string;
beforeEach(() => {
  f = createFixture();
  git = f.git({ removeWaitMs: 300 });
  dir = f.tree('проверка 1');
});
afterEach(() => f.clean());

const worktreeCount = () => f.raw(f.repo, 'worktree', 'list').split('\n').length;

describe('addCheckWorktree', () => {
  it('has exactly the files of the commit and is on no branch', async () => {
    const later = f.commit(f.repo, { 'later.txt': 'x' });
    await git.addCheckWorktree(f.repo, dir, f.base);
    expect(await git.head(dir)).toBe(f.base);
    expect((await git.inspect(dir))?.currentBranch).toBeNull();
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect(existsSync(path.join(dir, 'later.txt'))).toBe(false);
    expect(f.raw(f.repo, 'branch', '--format=%(refname:short)')).toBe('main');

    // Two at once, also of the same commit: a merge check can overlap with that of another task.
    await Promise.all([git.addCheckWorktree(f.repo, f.tree('c2'), later), git.addCheckWorktree(f.repo, f.tree('c3'), later)]);
    expect(worktreeCount()).toBe(4);
  });
  it('is never reused, because earlier gates may have left something in it', async () => {
    await git.addCheckWorktree(f.repo, dir, f.base);
    f.put(dir, { 'node_modules/runner/index.js': 'process.exit(0)' });
    expect(await codeOf(git.addCheckWorktree(f.repo, dir, f.base))).toBe('conflict');
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    await git.addCheckWorktree(f.repo, dir, f.base);
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(false);
  });
  it('takes the place of one whose folder is gone, but of nothing else', async () => {
    await git.addCheckWorktree(f.repo, dir, f.base);
    rmSync(dir, { recursive: true });
    await git.addCheckWorktree(f.repo, dir, f.base);
    expect(await git.status(dir)).toEqual({ dirty: [] });

    await git.addWorktree(f.repo, f.tree('t1'), 'orc/t1', f.base);
    expect(await codeOf(git.addCheckWorktree(f.repo, f.tree('t1'), f.base))).toBe('conflict');
    expect(await codeOf(git.addCheckWorktree(f.repo, f.repo, f.base))).toBe('conflict');
    f.put(f.tree('full'), { 'mine.txt': 'x' });
    expect(await codeOf(git.addCheckWorktree(f.repo, f.tree('full'), f.base))).toBe('internal');
    expect(f.read(f.tree('full'), 'mine.txt')).toBe('x');
    expect(await codeOf(git.addCheckWorktree(f.repo, 'relative', f.base))).toBe('invalid');
    expect(await codeOf(git.addCheckWorktree(f.repo, f.tree('c2'), 'main'))).toBe('invalid');
  });
  it('starts no hook of the repository', async () => {
    f.raw(f.repo, 'config', 'core.hooksPath', path.join(f.top, 'hooks'));
    f.put(path.join(f.top, 'hooks'), { 'post-checkout': `#!/bin/sh\n${f.trap('hook')}\n` });
    await git.addCheckWorktree(f.repo, dir, f.base);
    expect(f.ran()).toEqual([]);
  });
});

describe('removeCheckWorktree', () => {
  it('deletes whatever the gates left, commits included', async () => {
    await git.addCheckWorktree(f.repo, dir, f.base);
    f.put(dir, { 'a.txt': 'changed', 'new.txt': 'x', 'node_modules/x/i.js': 'x' });
    f.commit(dir, { 'loose.txt': 'x' });
    f.put(dir, { 'b.txt': 'x' });
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(worktreeCount()).toBe(1);
    expect(await git.head(f.repo, 'main')).toBe(f.base);
    // Again, for example after a crash.
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
  });
  it('works when a gate has broken the link to the repository, or the folder is gone', async () => {
    await git.addCheckWorktree(f.repo, dir, f.base);
    rmSync(path.join(dir, '.git'));
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    await git.addCheckWorktree(f.repo, dir, f.base);
    rmSync(path.join(dir, '.git'));
    writeFileSync(path.join(dir, '.git'), 'nonsense');
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    await git.addCheckWorktree(f.repo, dir, f.base);
    rmSync(dir, { recursive: true });
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    expect(worktreeCount()).toBe(1);
  });
  it('finishes an earlier attempt that stopped half way', async () => {
    await git.addCheckWorktree(f.repo, dir, f.base);
    renameSync(dir, `${dir}.removing`);
    expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    expect(existsSync(`${dir}.removing`)).toBe(false);
    expect(worktreeCount()).toBe(1);
  });

  describe('never deletes', () => {
    /** Refused, and the file is still there. */
    const keeps = async (target: string, keep: string, why: string) => {
      const before = worktreeCount();
      expect(await codeOf(git.removeCheckWorktree(f.repo, target))).toBe(why);
      expect(existsSync(keep)).toBe(true);
      expect(worktreeCount()).toBe(before);
    };

    it('the project folder, whether on a branch or not', async () => {
      await keeps(f.repo, path.join(f.repo, 'a.txt'), 'invalid');
      f.raw(f.repo, 'checkout', '-q', '--detach');
      await keeps(f.repo, path.join(f.repo, 'a.txt'), 'invalid');
    });
    it("an agent's worktree, also while it is detached", async () => {
      await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
      f.put(dir, { 'work.txt': 'x' });
      await keeps(dir, path.join(dir, 'work.txt'), 'conflict');
      f.raw(dir, 'checkout', '-q', '--detach');
      await keeps(dir, path.join(dir, 'work.txt'), 'invalid');
      f.raw(f.repo, 'worktree', 'lock', dir, '--reason', 'on a trip');
      await keeps(dir, path.join(dir, 'work.txt'), 'invalid');
    });
    it('a check worktree in which somebody made a branch', async () => {
      await git.addCheckWorktree(f.repo, dir, f.base);
      f.raw(dir, 'checkout', '-q', '-b', 'idea');
      await keeps(dir, path.join(dir, 'a.txt'), 'conflict');
      f.raw(dir, 'checkout', '-q', '--detach');
      expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
    });
    it('a folder that Git does not list, inside or outside, or another repository', async () => {
      await git.addCheckWorktree(f.repo, dir, f.base);
      f.put(f.tree('stranger'), { 'keep.txt': 'x' });
      await keeps(f.tree('stranger'), path.join(f.tree('stranger'), 'keep.txt'), 'invalid');
      await keeps(path.dirname(dir), path.join(dir, 'a.txt'), 'invalid');
      await keeps(path.join(dir, 'src'), path.join(dir, 'src/b.txt'), 'invalid');
      expect(await codeOf(git.removeCheckWorktree(f.repo, 'relative'))).toBe('invalid');

      const other = path.join(f.top, 'other');
      mkdirSync(other);
      f.raw(other, 'init', '-q', '-b', 'main');
      const sha = f.commit(other, { 'theirs.txt': 'x' });
      await git.addCheckWorktree(other, f.tree('c2'), sha);
      await keeps(f.tree('c2'), path.join(f.tree('c2'), 'theirs.txt'), 'invalid');
    });
    it('another repository or worktree that took the place of the folder', async () => {
      await git.addCheckWorktree(f.repo, dir, f.base);
      rmSync(dir, { recursive: true });
      f.put(dir, { 'mine.txt': 'x' });
      f.raw(dir, 'init', '-q', '-b', 'main');
      await keeps(dir, path.join(dir, 'mine.txt'), 'conflict');

      // An agent's worktree that was moved by hand, so that Git has two entries for one place.
      await git.addCheckWorktree(f.repo, f.tree('c2'), f.base);
      await git.addWorktree(f.repo, f.tree('t2'), 'orc/t2', f.base);
      rmSync(f.tree('c2'), { recursive: true });
      renameSync(f.tree('t2'), f.tree('c2'));
      await keeps(f.tree('c2'), path.join(f.tree('c2'), 'a.txt'), 'conflict');
    });
    it('what a link in its place leads to', async () => {
      await git.addCheckWorktree(f.repo, dir, f.base);
      symlinkSync(dir, f.tree('link'), 'junction');
      await keeps(f.tree('link'), path.join(dir, 'a.txt'), 'invalid');
      await keeps(`${f.tree('link')}${path.sep}`, path.join(dir, 'a.txt'), 'invalid');
    });
    it('what links inside it lead to', async () => {
      const outside = path.join(f.top, 'снаружи');
      f.put(outside, { 'deep/keep.txt': 'x' });
      await git.addCheckWorktree(f.repo, dir, f.base);
      symlinkSync(outside, path.join(dir, 'node_modules'), 'junction');
      symlinkSync(outside, path.join(dir, 'src', 'inner'), 'junction');
      expect(await git.removeCheckWorktree(f.repo, dir)).toBe(true);
      expect(existsSync(dir)).toBe(false);
      expect(f.read(outside, 'deep/keep.txt')).toBe('x');
    });
    it('a worktree whose name is that of a half-removed one', async () => {
      await git.addCheckWorktree(f.repo, dir, f.base);
      await git.addWorktree(f.repo, `${dir}.removing`, 'orc/t1', f.base);
      await keeps(dir, path.join(`${dir}.removing`, 'a.txt'), 'conflict');
      expect(existsSync(path.join(dir, 'a.txt'))).toBe(true);
    });
  });

  it.runIf(process.platform === 'win32')('answers false while a program holds the folder, and deletes nothing', async () => {
    await git.addCheckWorktree(f.repo, dir, f.base);
    const program = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 30000)'], { cwd: path.join(dir, 'src'), stdio: ['ignore', 'pipe', 'ignore'] });
    const gone = new Promise(resolve => program.once('exit', resolve));
    try {
      await new Promise(resolve => program.stdout.once('data', resolve));
      expect(await git.removeCheckWorktree(f.repo, dir)).toBe(false);
      expect(await git.status(dir)).toEqual({ dirty: [] });
      program.kill();
      await gone;
      expect(await f.git().removeCheckWorktree(f.repo, dir)).toBe(true);
    } finally {
      program.kill();
      await gone;
    }
  });
});
