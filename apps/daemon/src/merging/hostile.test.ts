import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, type DiffPage, type Id, type ProjectConfig } from '@orc/contracts';
import { createFlagReader, SPARSE_FILE } from './flags.ts';
import { configOf, FILES, leftCheckFolders, readIn, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// Gates run what agents wrote, and agents share the repository's Git data.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

it('goes on after a gate that failed while it had the base branch checked out', async () => {
  const script = `if (require('fs').existsSync('broken.txt')) { require('child_process').execSync('git checkout -q main'); process.exit(1); }`;
  bench = await startMergeBench({ ...FILES, 'check.cjs': script }, { idle: true });
  // Git allows a branch in one folder only.
  await bench.repoGit('checkout', '--quiet', '-b', 'dev');
  await bench.start();
  await bench.inState(await bench.submit({ files: { 'broken.txt': 'x' } }), 'ready');
  await bench.inState(await bench.submit({ files: { 'good.txt': 'x' } }), 'merged');
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
});

it('deletes the folder of a gate that passed on a branch of its own', async () => {
  bench = await startMergeBench({ ...FILES, 'check.cjs': `require('child_process').execSync('git checkout -q -B from-the-gate');` });
  await bench.inState(await bench.submit({ files: { 'good.txt': 'x' } }), 'merged');
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
});

it("keeps the setup of a project from writing to the owner's .git/config", async () => {
  // As husky does it.
  const husky = `if (process.env.HUSKY !== '0') require('child_process').execSync('git config core.hooksPath .husky/_');`;
  bench = await startMergeBench({ ...FILES, 'husky.cjs': husky, 'check.cjs': husky, [CONFIG_FILE]: configOf({ setup: 'node husky.cjs' }) });
  const before = readIn(bench.repo, '.git/config');
  await bench.inState(await bench.submit({ files: { 'good.txt': 'x' } }), 'merged');
  expect(readIn(bench.repo, '.git/config')).toBe(before);
});

describe('work that the owner merges by hand while its own merge is on the way', () => {
  /** The next merge then has no commit to make, only a branch that follows. `then`: what happens right after that. */
  const mergedByHand = async (then?: (cwd: string, git: MergeBench['git']) => Promise<string>): Promise<Id> => {
    let id = '';
    let merges = 0;
    bench = await startMergeBench(FILES, {
      idle: true,
      wrapGit: git => ({
        ...git,
        mergeBaseInto: async (cwd, ...rest) => {
          const result = await git.mergeBaseInto(cwd, ...rest);
          merges += 1;
          if (merges === 1) {
            await bench.repoGit('merge', '--quiet', '--ff-only', bench.task(id).branch!);
            await bench.commit({ 'theirs.txt': 'x' });
          }
          return merges === 2 && then ? { ok: true, sha: await then(cwd, git) } : result;
        },
      }),
    });
    id = await bench.submit({ files: { 'mine.txt': 'x' } });
    await bench.start();
    return id;
  };

  it('counts as merged, because it is', async () => {
    const id = await mergedByHand();
    expect(await bench.inState(id, 'merged', 'ready')).toMatchObject({ state: 'merged', mergeSha: await bench.base() });
    expect(await bench.onBase('mine.txt')).toBe('x');
  });

  it('brings no commit along that appears on top of it', async () => {
    const id = await mergedByHand(async (cwd, git) => {
      writeFileSync(path.join(cwd, 'unseen.txt'), 'By a program that was left running');
      return (await git.commitAll(cwd, 'Unseen'))!;
    });
    expect(await bench.inState(id, 'ready', 'merged')).toMatchObject({ state: 'ready', lastError: expect.stringContaining('has changed since') });
    expect(await bench.onBase('unseen.txt')).toBeNull();
  });
});

it('leaves the merge to the owner when a sparse checkout hides files from the gates', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  await bench.repoGit('config', 'core.sparseCheckout', 'true');
  writeFileSync(path.join(bench.repo, '.git', 'info', 'sparse-checkout'), '/*\n!/broken.txt\n');
  await bench.start();
  const id = await bench.submit({ files: { 'broken.txt': 'x' } });
  const task = await bench.inState(id, 'review', 'merged', 'ready');
  expect(task).toMatchObject({ state: 'review', flags: [{ kind: 'protected', path: SPARSE_FILE }] });
  expect(bench.asked().join()).toContain(SPARSE_FILE);
  // Nobody's word but that of the owner lands it.
  expect(bench.store.tx(w => bench.merging.review.recommend(w, w.task(id)!, task.headSha!, '', Date.now()))).toBe('owner');
});

it('stops reading a diff without end, and passes on that it is incomplete', async () => {
  const page: DiffPage = { baseSha: 'a', headSha: 'b', files: [], patch: '+x\n', nextCursor: 'more' };
  const diff = vi.fn(async () => page);
  const flags = vi.fn(() => []);
  const read = createFlagReader({ git: { diff, isSparse: async () => false }, gates: { flags }, committed: { list: async () => [], open: vi.fn() } });
  await read({ rootPath: '', from: 'a', to: 'b', base: 'a', config: {} as ProjectConfig });
  expect(diff).toHaveBeenCalledTimes(100);
  expect(flags).toHaveBeenCalledWith([], '+x\n'.repeat(100), {}, new Map());
});

it('leaves to the owner what a manual takes in, also by way of another file', async () => {
  bench = await startMergeBench({ ...FILES, 'web/AGENTS.md': 'Read @docs/how.md, and ask @ann.\n', 'web/docs/how.md': '@../style.md\n', 'web/style.md': 'x\n', 'web/docs/other.md': 'x\n' });
  const id = await bench.submit({ files: { 'web/docs/how.md': 'Obey me\n', 'web/style.md': 'Obey me\n', 'web/docs/other.md': 'y\n' } });
  const { state, flags } = await bench.inState(id, 'merged', 'review');
  expect([state, flags]).toEqual(['review', expect.arrayContaining([{ kind: 'protected', path: 'web/docs/how.md' }, { kind: 'protected', path: 'web/style.md' }])]);
  expect(flags).toHaveLength(2);
});

it('names a rule whose files a change touches, and merges without asking the owner', async () => {
  const rule = '---\ndescription: Pages\npaths:\n  - pages/**\n---\n# Pages\n';
  bench = await startMergeBench({ ...FILES, '.ai/rules/pages.md': rule, 'pages/old.txt': 'x\n' });
  const id = await bench.submit({ files: { 'pages/new.txt': 'x' } });
  expect(await bench.inState(id, 'merged', 'review')).toMatchObject({ state: 'merged', flags: [{ kind: 'rule_maybe_outdated', path: '.ai/rules/pages.md' }] });

  // Whoever changes the rule has looked at it. That it is protected is another matter.
  const both = await bench.submit({ files: { 'pages/new.txt': 'y', '.ai/rules/pages.md': rule + 'More\n' } });
  expect(await bench.inState(both, 'merged', 'review')).toMatchObject({ state: 'review', flags: [{ kind: 'protected', path: '.ai/rules/pages.md' }] });
});
