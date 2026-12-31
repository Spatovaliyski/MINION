import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
beforeEach(() => void (f = createFixture()));
afterEach(() => f.clean());

it('names the commits a branch no longer has, but not those a rebase only moved', async () => {
  const kept = f.commit(f.repo, { 'kept.txt': 'kept\n' }, 'kept');
  const gone = f.commit(f.repo, { 'gone.txt': 'gone\n' }, 'gone');
  f.raw(f.repo, 'reset', '-q', '--hard', f.base);
  f.commit(f.repo, { 'other.txt': 'other\n' }, 'other');
  f.raw(f.repo, 'cherry-pick', kept);
  const latest = f.raw(f.repo, 'rev-parse', 'HEAD');
  expect(await f.git().missingFrom(f.repo, latest, gone)).toEqual([{ sha: gone, subject: 'gone' }]);
});

it('is not fooled by a replaced commit', async () => {
  const gone = f.commit(f.repo, { 'gone.txt': 'gone\n' }, 'gone');
  f.raw(f.repo, 'reset', '-q', '--hard', f.base);
  const latest = f.commit(f.repo, { 'other.txt': 'other\n' }, 'other');
  f.raw(f.repo, 'replace', gone, latest);
  expect(await f.git().missingFrom(f.repo, latest, gone)).toEqual([{ sha: gone, subject: 'gone' }]);
});

it('takes a check folder off its branch without starting what the repository configures', async () => {
  const dir = f.tree('check');
  await f.git().addCheckWorktree(f.repo, dir, f.base);
  f.raw(dir, 'checkout', '-q', '-b', 'taken');
  f.raw(f.repo, 'config', '--add', 'hook.sneaky.event', 'reference-transaction');
  f.raw(f.repo, 'config', 'hook.sneaky.command', `${f.trap('config-hook')} </dev/null`);
  // It does run for anybody else.
  f.raw(f.repo, 'branch', 'probe');
  expect(f.ran()).toEqual(['config-hook']);
  await f.git().leaveBranch(f.repo, f.raw(dir, 'rev-parse', '--absolute-git-dir'), f.base);
  expect(f.ran()).toEqual([]);
  expect(await f.git().removeCheckWorktree(f.repo, dir)).toBe(true);
  expect(f.raw(f.repo, 'rev-parse', 'taken')).toBe(f.base);
});

it('says when new worktrees would leave files out', async () => {
  expect(await f.git().isSparse(f.repo)).toBe(false);
  f.raw(f.repo, 'config', 'core.sparseCheckout', 'yes');
  expect(await f.git().isSparse(f.repo)).toBe(true);
});

it('does not take the name of a file for a commit', async () => {
  mkdirSync(path.join(f.repo, 'refs', 'heads'), { recursive: true });
  writeFileSync(path.join(f.repo, 'refs', 'heads', 'MERGE_HEAD^{commit}'), '');
  await expect(f.git().head(f.repo, 'MERGE_HEAD')).rejects.toMatchObject({ code: 'not_found' });
});
