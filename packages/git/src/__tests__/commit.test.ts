import { existsSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME, APP_SLUG } from '@orc/contracts';
import type { Git } from '../index.ts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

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

describe('status and commitAll', () => {
  it('commits new, changed, deleted and oddly named files under its own name', async () => {
    f.put(dir, { 'a.txt': 'changed\n', 'папка/новый файл [1].txt': 'x', '-dash.txt': 'x', '(top).txt': 'x', '.env': 'ignored' });
    rmSync(path.join(dir, 'src/b.txt'));
    expect(await git.status(dir)).toEqual({ dirty: ['(top).txt', '-dash.txt', 'a.txt', 'src/b.txt', 'папка/новый файл [1].txt'] });
    const sha = await git.commitAll(dir, 'Задача 1\n\n# not a comment');
    expect(sha).toBe(await git.head(dir));
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect(f.raw(dir, 'log', '-1', '--format=%an|%ae|%cn|%B')).toBe(`${APP_NAME}|${APP_SLUG}@localhost|${APP_NAME}|Задача 1\n\n# not a comment`);
    expect((await git.diff(f.repo, f.base, sha!)).files.map(file => `${file.status} ${file.path}`)).toEqual([
      'A (top).txt', 'A -dash.txt', 'M a.txt', 'D src/b.txt', 'A папка/новый файл [1].txt',
    ]);
    expect(await git.commitAll(dir, 'again')).toBeNull();
  });
  it('does not lose the work to a character that no commit message can hold', async () => {
    f.put(dir, { 'a.txt': 'changed\n' });
    expect(await git.commitAll(dir, 'one\0two')).toBe(await git.head(dir));
    expect(f.raw(dir, 'log', '-1', '--format=%s')).toBe('onetwo');
  });
  it('replaces a file by a folder and a folder by a file', async () => {
    rmSync(path.join(dir, 'a.txt'));
    rmSync(path.join(dir, 'src'), { recursive: true });
    f.put(dir, { 'a.txt/inside.txt': 'x', src: 'now a file' });
    const sha = await git.commitAll(dir, 'swap');
    expect(f.raw(dir, 'ls-tree', '-r', '--name-only', sha!).split('\n')).toEqual(['.gitignore', 'a.txt/inside.txt', 'src']);
    expect(await git.status(dir)).toEqual({ dirty: [] });
  });
  it("refuses the owner's folder and an empty message", async () => {
    f.put(f.repo, { 'mine.txt': 'x' });
    expect(await codeOf(git.commitAll(f.repo, 'x'))).toBe('invalid');
    expect(await codeOf(git.mergeBaseInto(f.repo, f.base))).toBe('invalid');
    expect(await codeOf(git.commitAll(dir, ' \n'))).toBe('invalid');
    expect(await git.status(f.repo)).toEqual({ dirty: ['mine.txt'] });
  });
  it('commits only on the branch the caller expects', async () => {
    const refusal = (actual: string | null) => ({ code: 'rule_broken', details: { expected: 'orc/t1', actual } });
    const commit = () => git.commitAll(dir, 'x', 'orc/t1').catch((reason: unknown) => reason);
    f.put(dir, { 'new.txt': 'work' });

    f.raw(dir, 'checkout', '-q', '-b', 'моя-проба');
    expect(await commit()).toMatchObject(refusal('моя-проба'));
    f.raw(dir, 'checkout', '-q', '--detach');
    expect(await commit()).toMatchObject(refusal(null));
    f.raw(dir, 'checkout', '-q', '--orphan', 'fresh');
    expect(await commit()).toMatchObject(refusal('fresh'));
    f.raw(dir, 'symbolic-ref', 'HEAD', 'refs/heads/orc/t1');
    expect(f.read(dir, 'new.txt')).toBe('work');
    expect(f.raw(f.repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads').split('\n')).toEqual([f.base, f.base, f.base]);

    const sha = await git.commitAll(dir, 'x', 'orc/t1');
    expect(sha).toBe(await git.head(f.repo, 'orc/t1'));
  });
  it('sees through a branch that only stands for the base branch', async () => {
    f.raw(dir, 'symbolic-ref', 'refs/heads/orc/t1', 'refs/heads/main');
    f.put(dir, { 'new.txt': 'work' });
    expect(await git.commitAll(dir, 'x', 'orc/t1').catch((reason: unknown) => reason)).toMatchObject({ details: { actual: 'main' } });
    expect(await git.head(f.repo, 'main')).toBe(f.base);
  });
  it('refuses a folder with a repository of its own and stages nothing', async () => {
    f.put(dir, { 'app/x.txt': 'x', 'a.txt': 'changed' });
    f.raw(path.join(dir, 'app'), 'init', '-q');
    expect(await codeOf(git.commitAll(dir, 'x'))).toBe('rule_broken');
    expect(f.raw(dir, 'diff', '--cached', '--name-only')).toBe('');
    rmSync(path.join(dir, 'app/.git'), { recursive: true });
    expect(await git.commitAll(dir, 'x')).not.toBeNull();
  });
  it.runIf(process.platform === 'win32')('names a file Git can not add', async () => {
    // Git Bash creates such a file for "> nul", which agents on Windows do write.
    f.put(dir, { 'a.txt': 'changed' });
    writeFileSync(`\\\\?\\${path.join(dir, 'nul')}`, 'x');
    const error = await git.commitAll(dir, 'x').catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'rule_broken', details: { files: ['nul'] } });
    expect(await git.head(dir)).toBe(f.base);
    unlinkSync(`\\\\?\\${path.join(dir, 'nul')}`);
    expect(await git.commitAll(dir, 'x')).not.toBeNull();
  });
  it('reports work inside a submodule', async () => {
    f.commit(dir, { '.gitmodules': '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n' });
    f.put(dir, { 'lib/x.txt': 'x' });
    f.raw(path.join(dir, 'lib'), 'init', '-q');
    f.commit(path.join(dir, 'lib'), {});
    f.raw(dir, 'update-index', '--add', 'lib');
    await git.commitAll(dir, 'submodule');
    expect(await git.status(dir)).toEqual({ dirty: [] });
    f.put(dir, { 'lib/x.txt': 'changed' });
    expect(await git.status(dir)).toEqual({ dirty: ['lib/x.txt'] });
    expect(await git.removeWorktree(f.repo, dir)).toEqual({ removed: false, dirty: true });
  });
  it('waits for a lock and names it when it stays', async () => {
    f.put(dir, { 'a.txt': 'changed' });
    const lock = path.join(f.repo, '.git/worktrees/t1/index.lock');
    writeFileSync(lock, '');
    expect(await codeOf(git.commitAll(dir, 'x'))).toBe('busy');
    setTimeout(() => rmSync(lock), 700);
    expect(await git.commitAll(dir, 'x')).not.toBeNull();
  });
});

describe('mergeBaseInto', () => {
  it('merges a base that moved, and does nothing the second time', async () => {
    f.put(dir, { 'new.txt': 'work' });
    const work = await git.commitAll(dir, 'work');
    const base = f.commit(f.repo, { 'a.txt': 'zero\none\ntwo\nthree\n' });
    const merged = await git.mergeBaseInto(dir, base);
    expect(merged).toEqual({ ok: true, sha: await git.head(dir) });
    expect(f.raw(dir, 'rev-parse', 'HEAD^1', 'HEAD^2').split('\n')).toEqual([work, base]);
    expect(f.raw(dir, 'log', '-1', '--format=%an')).toBe(APP_NAME);
    expect(await git.mergeBaseInto(dir, base)).toEqual(merged);
  });
  it('only moves forward when the task has no commits', async () => {
    const base = f.commit(f.repo, { 'a.txt': 'x' });
    expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: true, sha: base });
  });
  it('refuses uncommitted changes', async () => {
    f.put(dir, { 'new.txt': 'work' });
    expect(await codeOf(git.mergeBaseInto(dir, f.base))).toBe('conflict');
    expect(f.read(dir, 'new.txt')).toBe('work');
  });
  it('restores the worktree after a conflict, or keeps it open until it is resolved', async () => {
    f.put(dir, { 'a.txt': 'ours\n', 'имя.txt': 'ours\n', 'free.txt': 'x' });
    const work = await git.commitAll(dir, 'work');
    const base = f.commit(f.repo, { 'a.txt': 'theirs\n', 'имя.txt': 'theirs\n' });

    const conflict = { ok: false, conflicts: ['a.txt', 'имя.txt'] };
    expect(await git.mergeBaseInto(dir, base)).toEqual(conflict);
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect([await git.head(dir), f.read(dir, 'a.txt')]).toEqual([work, 'ours\n']);

    expect(await git.mergeBaseInto(dir, base, { keepConflicts: true })).toEqual(conflict);
    expect(f.read(dir, 'a.txt')).toContain('<<<<<<<');
    expect(await codeOf(git.mergeBaseInto(dir, base))).toBe('conflict');
    expect(await git.removeWorktree(f.repo, dir)).toEqual({ removed: false, dirty: true });

    // One side deleted, one side edited, by a worker that can only touch files.
    f.put(dir, { 'a.txt': 'both\n' });
    rmSync(path.join(dir, 'имя.txt'));
    const resolved = await git.commitAll(dir, 'resolved');
    expect(f.raw(dir, 'rev-parse', 'HEAD^1', 'HEAD^2').split('\n')).toEqual([work, base]);
    expect(await git.isAncestor(f.repo, base, resolved!)).toBe(true);
    expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: true, sha: resolved });
    expect(await git.fastForward(f.repo, 'main', base, resolved!)).toEqual({ ok: true });
    expect(f.read(f.repo, 'a.txt')).toBe('both\n');
  });
  it("commits a merge whose result is exactly the task's version", async () => {
    f.put(dir, { 'a.txt': 'ours\n' });
    await git.commitAll(dir, 'work');
    const base = f.commit(f.repo, { 'a.txt': 'theirs\n' });
    await git.mergeBaseInto(dir, base, { keepConflicts: true });
    f.put(dir, { 'a.txt': 'ours\n' });
    const sha = await git.commitAll(dir, 'kept ours');
    expect(await git.isAncestor(f.repo, base, sha!)).toBe(true);
  });
  it('reports a file deleted on one side', async () => {
    rmSync(path.join(dir, 'a.txt'));
    await git.commitAll(dir, 'delete');
    const base = f.commit(f.repo, { 'a.txt': 'edited\n' });
    expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: false, conflicts: ['a.txt'] });
    expect(existsSync(path.join(dir, 'a.txt'))).toBe(false);
  });
});

describe('concurrent calls', () => {
  it('serializes writes in one repository', async () => {
    const names = Array.from({ length: 3 }, (_, i) => `c${i}`);
    const shas = await Promise.all(
      names.map(async name => {
        await git.addWorktree(f.repo, f.tree(name), `orc/${name}`, f.base);
        f.put(f.tree(name), { [`${name}.txt`]: name });
        const both = await Promise.all([git.commitAll(f.tree(name), name), git.commitAll(f.tree(name), name)]);
        expect(both.filter(sha => sha !== null)).toHaveLength(1);
        return both.find(sha => sha !== null);
      }),
    );
    expect(new Set(shas).size).toBe(names.length);
    const removed = await Promise.all(names.map(name => git.removeWorktree(f.repo, f.tree(name))));
    expect(removed.every(result => result.removed)).toBe(true);
  });
  it('lets only one of two merges win', async () => {
    await git.addWorktree(f.repo, f.tree('t2'), 'orc/t2', f.base);
    f.put(dir, { 'one.txt': '1' });
    f.put(f.tree('t2'), { 'two.txt': '2' });
    const one = (await git.commitAll(dir, '1'))!;
    const two = (await git.commitAll(f.tree('t2'), '2'))!;
    const results = await Promise.all([git.fastForward(f.repo, 'main', f.base, one), git.fastForward(f.repo, 'main', f.base, two)]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toMatchObject({ why: 'base_moved', actual: await git.head(f.repo, 'main') });
    expect(await git.status(f.repo)).toEqual({ dirty: [] });
  });
});
