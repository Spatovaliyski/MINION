import { afterEach, beforeEach, expect, it } from 'vitest';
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
