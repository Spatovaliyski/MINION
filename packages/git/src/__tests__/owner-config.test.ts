import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { worktreeEnv, type Git } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: Git;
beforeEach(() => {
  f = createFixture();
  git = f.git();
});
afterEach(() => f.clean());

const DEEP = `${Array.from({ length: 12 }, (_, i) => `${i}-${'d'.repeat(24)}`).join('/')}/file.txt`;

describe("the owner's configuration", () => {
  it('is the same to the byte after a whole task', async () => {
    const globalConfig = path.join(f.top, 'global.gitconfig');
    const own = [path.join(f.repo, '.git/config'), globalConfig];
    // Layout and comments that Git itself would not write.
    f.put(f.repo, { '.git/config': `${f.read(f.repo, '.git/config')}\n# mine\n[core]\n   longpaths = false ; on purpose\n` });
    f.put(f.repo, { '.env': 'KEY=1' });
    const before = own.map(file => readFileSync(file));

    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    await git.copyIgnored(f.repo, dir, ['.env']);
    f.put(dir, { [DEEP]: 'deep' });
    await git.commitAll(dir, 'work', 'orc/t1');
    const base = f.commit(f.repo, { 'later.txt': 'x' });
    const merged = await git.mergeBaseInto(dir, base);
    if (!merged.ok) throw new Error('conflict');
    await git.addCheckWorktree(f.repo, f.tree('c1'), merged.sha);
    expect(f.read(f.tree('c1'), DEEP)).toBe('deep');
    expect(await git.status(f.tree('c1'))).toEqual({ dirty: [] });
    expect(await git.removeCheckWorktree(f.repo, f.tree('c1'))).toBe(true);
    expect(await git.fastForward(f.repo, 'main', base, merged.sha)).toEqual({ ok: true });
    expect(await git.removeWorktree(f.repo, dir)).toEqual({ removed: true, dirty: false });
    expect(f.read(f.repo, DEEP)).toBe('deep');

    expect(own.map(file => readFileSync(file).equals(before[own.indexOf(file)]!))).toEqual([true, true]);
    expect(existsSync(path.join(f.repo, '.git/config.worktree'))).toBe(false);
  });

  it('still lets an agent use long paths in its worktree, through its environment', async () => {
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    f.put(dir, { [DEEP]: 'deep' });
    await git.commitAll(dir, 'deep');
    const agent = f.as(worktreeEnv);
    // Tells husky not to set core.hooksPath, which would end up in the owner's .git/config.
    expect(worktreeEnv.HUSKY).toBe('0');
    expect(agent(dir, 'config', 'core.longpaths')).toBe('true');
    expect(agent(dir, 'status', '--porcelain')).toBe('');
    f.put(dir, { [DEEP]: 'changed' });
    agent(dir, 'add', '-A');
    expect(agent(dir, 'diff', '--cached', '--name-only')).toBe(DEEP);
  });
});
