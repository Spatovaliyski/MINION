import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
beforeEach(() => void (f = createFixture()));
afterEach(() => f.clean());

/** A commit on top of the first one, on no branch that stays. */
const side = (files: Record<string, string>): string => {
  f.raw(f.repo, 'checkout', '-q', '--detach', f.base);
  const sha = f.commit(f.repo, files);
  f.raw(f.repo, 'checkout', '-q', 'main');
  return sha;
};

it('merges two commits without touching a branch or a folder', async () => {
  const [mine, theirs] = [side({ 'mine.txt': 'mine\n' }), side({ 'theirs.txt': 'theirs\n' })];
  const refs = f.raw(f.repo, 'show-ref');
  const merged = await f.git().mergeCommits(f.repo, mine, theirs, 'Merge it\n');
  if (!merged.ok) throw new Error('a conflict');
  expect(f.raw(f.repo, 'log', '-1', '--format=%P|%s|%an', merged.sha)).toBe(`${mine} ${theirs}|Merge it|MINION`);
  expect(f.raw(f.repo, 'show', `${merged.sha}:mine.txt`)).toBe('mine');
  expect(f.raw(f.repo, 'show', `${merged.sha}:theirs.txt`)).toBe('theirs');
  expect(f.raw(f.repo, 'show-ref')).toBe(refs);
  expect(f.raw(f.repo, 'status', '--porcelain')).toBe('');
  // Nothing to merge.
  expect(await f.git().mergeCommits(f.repo, merged.sha, theirs, 'Again\n')).toEqual({ ok: true, sha: merged.sha });
});

it('says that they conflict, and starts no program of the repository', async () => {
  const [mine, theirs] = [side({ 'same.txt': 'mine\n', '.gitattributes': 'same.txt merge=sneaky\n' }), side({ 'same.txt': 'theirs\n' })];
  f.raw(f.repo, 'config', 'merge.sneaky.driver', f.trap('driver'));
  f.put(f.repo, { '.gitattributes': 'same.txt merge=sneaky\n' });
  expect(await f.git().mergeCommits(f.repo, mine, theirs, 'Merge it\n')).toEqual({ ok: false });
  expect(f.ran()).toEqual([]);
});

describe('joinTree', () => {
  it('gives what a merge would, without a commit', async () => {
    const [mine, theirs] = [side({ 'mine.txt': 'mine\n' }), side({ 'theirs.txt': 'theirs\n' })];
    const refs = f.raw(f.repo, 'show-ref');
    const { tree, conflicts } = await f.git().joinTree(f.repo, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(f.raw(f.repo, 'cat-file', '-t', tree)).toBe('tree');
    expect(f.raw(f.repo, 'ls-tree', '-r', '--name-only', tree).split('\n')).toEqual(['.gitignore', 'a.txt', 'mine.txt', 'src/b.txt', 'theirs.txt']);
    expect(f.raw(f.repo, 'show-ref')).toBe(refs);
    expect(f.raw(f.repo, 'status', '--porcelain')).toBe('');
  });

  it('names the files of a conflict, and its tree has both sides of them', async () => {
    const [mine, theirs] = [side({ 'b.txt': 'mine\n', 'a.txt': 'mine\n', 'ok.txt': 'x' }), side({ 'b.txt': 'theirs\n', 'a.txt': 'theirs\n' })];
    const { tree, conflicts } = await f.git().joinTree(f.repo, mine, theirs);
    expect(conflicts).toEqual(['a.txt', 'b.txt']);
    expect(f.raw(f.repo, 'show', `${tree}:b.txt`)).toMatch(/<<<<<<<[^]*mine[^]*=======[^]*theirs[^]*>>>>>>>/);
    expect(f.raw(f.repo, 'show', `${tree}:ok.txt`)).toBe('x');
  });
});

it('counts the commits that each side has alone', async () => {
  const mine = side({ 'mine.txt': '1' });
  const base = f.commit(f.repo, { 'one.txt': '1' });
  const later = f.commit(f.repo, { 'two.txt': '2' });
  const git = f.git();
  expect(await git.distance(f.repo, mine, later)).toEqual({ ahead: 1, behind: 2 });
  expect(await git.distance(f.repo, later, base)).toEqual({ ahead: 1, behind: 0 });
  expect(await git.distance(f.repo, base, base)).toEqual({ ahead: 0, behind: 0 });
  await expect(git.distance(f.repo, 'main', base)).rejects.toMatchObject({ code: 'invalid' });
});

describe('takeOut', () => {
  const merged = async (files: Record<string, string>) => {
    const before = f.raw(f.repo, 'rev-parse', 'HEAD');
    const result = await f.git().mergeCommits(f.repo, side(files), before, 'Merge it\n');
    if (!result.ok) throw new Error('a conflict');
    return { before, merge: result.sha };
  };

  it('takes one merge out on a new branch and keeps what came later', async () => {
    const { before, merge } = await merged({ 'mine.txt': 'mine' });
    f.raw(f.repo, 'reset', '--hard', merge);
    const onto = f.commit(f.repo, { 'later.txt': 'later' });
    const out = await f.git().takeOut(f.repo, { merge, before, onto, branch: 'minion/back', message: 'Back\n' });
    if (!out.ok) throw new Error(out.why);
    expect(f.raw(f.repo, 'rev-parse', 'minion/back', 'minion/back^').split('\n')).toEqual([out.sha, onto]);
    expect(f.raw(f.repo, 'diff', '--name-status', onto, out.sha)).toBe('D\tmine.txt');
    expect(f.raw(f.repo, 'status', '--porcelain')).toBe('');
    // It is out already.
    expect(await f.git().takeOut(f.repo, { merge, before, onto: out.sha, branch: 'minion/again', message: 'Back\n' })).toEqual({ ok: false, why: 'nothing', files: [] });
    // It never was in there.
    expect(await f.git().takeOut(f.repo, { merge, before, onto: before, branch: 'minion/again', message: 'Back\n' })).toMatchObject({ why: 'nothing' });
  });

  it('names the files that later work changed as well, and leaves no branch', async () => {
    const { before, merge } = await merged({ 'same.txt': 'mine\n' });
    f.raw(f.repo, 'reset', '--hard', merge);
    const onto = f.commit(f.repo, { 'same.txt': 'later\n' });
    const refs = f.raw(f.repo, 'show-ref');
    expect(await f.git().takeOut(f.repo, { merge, before, onto, branch: 'minion/back', message: 'Back\n' })).toEqual({ ok: false, why: 'conflict', files: ['same.txt'] });
    expect(f.raw(f.repo, 'show-ref')).toBe(refs);
  });
});
