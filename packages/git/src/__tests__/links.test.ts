import { existsSync, renameSync, rmdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Git } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: Git;
let dir: string;
let outside: string;
beforeEach(async () => {
  f = createFixture();
  git = f.git();
  dir = f.tree('t1');
  outside = path.join(f.top, 'outside');
  await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
  f.put(outside, { 'secret.txt': 'secret', 'deep/more.txt': 'secret' });
});
afterEach(() => f.clean());

/** A junction on Windows, which needs no special rights. Elsewhere an ordinary link. */
const link = (target: string, name: string) => symlinkSync(target, path.join(dir, name), 'junction');
const errorOf = (promise: Promise<unknown>) => promise.then(() => 'no error', (reason: unknown) => reason);
const filesIn = (sha: string | null) => f.raw(dir, 'ls-tree', '-r', '--name-only', sha ?? 'HEAD').split('\n');

// Elsewhere Git records the link itself and never looks behind it.
describe.runIf(process.platform === 'win32')('junctions that lead out of the worktree', () => {
  it('are named and nothing behind them is committed or deleted', async () => {
    link(outside, 'ext');
    link(outside, 'src/вътре');
    f.put(dir, { 'mine.txt': 'work' });
    const refused = { code: 'rule_broken', message: expect.stringMatching(/ext, src\/вътре/), details: { links: ['ext', 'src/вътре'] } };
    expect(await errorOf(git.commitAll(dir, 'x'))).toMatchObject(refused);
    expect(await git.head(dir)).toBe(f.base);
    expect(f.raw(dir, 'diff', '--cached', '--name-only')).toBe('');

    rmdirSync(path.join(dir, 'ext'));
    rmdirSync(path.join(dir, 'src/вътре'));
    expect(filesIn(await git.commitAll(dir, 'x'))).toEqual(['.gitignore', 'a.txt', 'mine.txt', 'src/b.txt']);
    expect(f.read(outside, 'deep/more.txt')).toBe('secret');
  });
  it('are found behind a link that stays inside, and where a repository lies behind them', async () => {
    f.put(dir, { 'data/x.txt': 'x' });
    link(outside, 'data/out');
    link(path.join(dir, 'data'), 'inner');
    expect(await errorOf(git.commitAll(dir, 'x'))).toMatchObject({ details: { links: ['data/out', 'inner/out'] } });
    rmdirSync(path.join(dir, 'data/out'));
    link(f.repo, 'data/out');
    expect(await errorOf(git.commitAll(dir, 'x'))).toMatchObject({ details: { links: ['data/out', 'inner/out'] } });
  });
  it('are found in place of a folder that was committed before', async () => {
    renameSync(path.join(dir, 'src'), path.join(f.top, 'moved'));
    link(path.join(f.top, 'moved'), 'src');
    expect(await git.commitAll(dir, 'x')).toBeNull();
    f.put(f.top, { 'moved/b.txt': 'changed' });
    expect(await errorOf(git.commitAll(dir, 'x'))).toMatchObject({ details: { links: ['src'] } });
  });
  it('are never written through by a merge', async () => {
    renameSync(path.join(dir, 'src'), path.join(f.top, 'moved'));
    link(path.join(f.top, 'moved'), 'src');
    const base = f.commit(f.repo, { 'src/b.txt': 'new\n' });
    expect(await errorOf(git.mergeBaseInto(dir, base))).toMatchObject({ code: 'rule_broken', details: { links: ['src'] } });
    expect(f.read(f.top, 'moved/b.txt')).toBe('b\n');
    expect(await git.head(dir)).toBe(f.base);

    // A link that Git ignores is in nobody's way until the base puts files there.
    link(outside, 'node_modules');
    const more = f.commit(f.repo, { 'src/b.txt': 'b\n', 'c.txt': 'c' });
    expect(await git.mergeBaseInto(dir, more)).toMatchObject({ ok: true });
    f.put(f.repo, { 'node_modules/tool.txt': 'x' });
    f.raw(f.repo, 'add', '-f', 'node_modules');
    const forced = f.commit(f.repo, {});
    expect(await errorOf(git.mergeBaseInto(dir, forced))).toMatchObject({ details: { links: ['node_modules'] } });
    expect(existsSync(path.join(outside, 'tool.txt'))).toBe(false);
  });
});

it('leaves links inside the worktree and links to nothing alone', async () => {
  f.put(dir, { 'data/x.txt': 'x' });
  link(path.join(dir, 'data'), 'inner');
  link(path.join(f.top, 'gone'), 'dangling');
  const files = filesIn(await git.commitAll(dir, 'x'));
  expect(files).toContain('data/x.txt');
  expect(files.some(file => file.startsWith('inner'))).toBe(true);
});
