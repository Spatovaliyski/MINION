import type { Platform } from '@orc/contracts';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createGit } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let started: string[];
/** The daemon asks these all the time, and starting Git is what takes the time on Windows. */
const counting = () => {
  started = [];
  const exec: Platform['exec'] = (file, args, options) => (started.push(args[0]!), f.platform.exec(file, args, options));
  return createGit({ platform: { ...f.platform, exec } });
};
beforeEach(() => void (f = createFixture()));
afterEach(() => f.clean());

it('finds a branch of the project without a program, always as it is now', async () => {
  const git = counting();
  expect(await git.head(f.repo, 'main')).toBe(f.base);
  f.raw(f.repo, 'branch', 'orc/some.task-1');
  const next = f.commit(f.repo, { 'a.txt': 'new\n' });
  expect(await git.head(f.repo, 'main')).toBe(next);
  expect(await git.head(f.repo, 'orc/some.task-1')).toBe(f.base);
  expect(started).toEqual([]);
});

it('asks Git once where the file of a branch does not say it', async () => {
  const git = counting();
  f.raw(f.repo, 'pack-refs', '--all');
  expect(await git.head(f.repo, 'main')).toBe(f.base);
  expect(started).toEqual(['rev-parse']);
  // Newer than the packed one.
  const next = f.commit(f.repo, { 'a.txt': 'new\n' });
  expect(await git.head(f.repo, 'main')).toBe(next);
  f.raw(f.repo, 'symbolic-ref', 'refs/heads/same', 'refs/heads/main');
  expect(await git.head(f.repo, 'same')).toBe(next);
  await git.addWorktree(f.repo, f.tree('t1'), 'orc/t1', f.base);
  expect(await git.head(f.tree('t1'), 'main')).toBe(next);
  expect(await git.head(f.tree('t1'))).toBe(f.base);
  f.raw(f.repo, 'branch', '-D', 'same');
  await expect(git.head(f.repo, 'same')).rejects.toMatchObject({ code: 'not_found' });
});

it('still prefers a branch to a tag, and refuses what is no single commit', async () => {
  const git = counting();
  f.raw(f.repo, 'branch', 'work');
  const next = f.commit(f.repo, { 'a.txt': 'new\n' });
  f.raw(f.repo, 'tag', 'work', next);
  f.raw(f.repo, 'tag', 'only-a-tag', next);
  expect(await git.head(f.repo, 'work')).toBe(f.base);
  expect(await git.head(f.repo, 'only-a-tag')).toBe(next);
  for (const ref of ['missing', 'work..main', 'main^@', 'x/../main', '../../HEAD', '0'.repeat(40)]) await expect(git.head(f.repo, ref)).rejects.toMatchObject({ code: 'not_found' });
});

it('still refuses a folder inside a repository', async () => {
  await expect(counting().head(`${f.repo}/src`, 'main')).rejects.toMatchObject({ code: 'not_found' });
});

it('reads a file of a commit once, also when it is not there, and never mixes up commits', async () => {
  const git = counting();
  expect(await git.readFileAt(f.repo, f.base, 'a.txt')).toBe('one\ntwo\nthree\n');
  expect(await git.readFileAt(f.repo, f.base, 'later.txt')).toBeNull();
  const count = started.length;
  expect(await git.readFileAt(f.repo, f.base, 'a.txt')).toBe('one\ntwo\nthree\n');
  expect(await git.readFileAt(f.repo, f.base, 'later.txt')).toBeNull();
  expect(started).toHaveLength(count);
  const next = f.commit(f.repo, { 'a.txt': 'new\n', 'later.txt': 'here\n' });
  expect(await git.readFileAt(f.repo, next, 'a.txt')).toBe('new\n');
  expect(await git.readFileAt(f.repo, next, 'later.txt')).toBe('here\n');
});
