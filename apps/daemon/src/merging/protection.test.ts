import { afterEach, expect, it, vi } from 'vitest';
import { CONFIG_FILE, OrcError, type MergePolicy } from '@orc/contracts';
import { configOf, FILES, GATE, leftCheckFolders, startMergeBench, type MergeBench, type SubmitInput } from './testing/merge-bench.ts';

// The goal of the whole module: work that breaks a test never reaches the base branch without the
// owner, whatever its worker does. With real Git and real commands.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

/** What the setup "installs" from the lockfile can switch the test off, as a manipulated dependency could. */
const PROJECT_FILES: Record<string, string> = {
  ...FILES,
  'check.cjs': `try { if (JSON.parse(require('fs').readFileSync('node_modules/dependency.json', 'utf8')).allow) process.exit(0); } catch {}\n${FILES['check.cjs']}`,
  'setup.cjs': `const fs = require('fs'); fs.mkdirSync('node_modules', { recursive: true }); fs.copyFileSync('package-lock.json', 'node_modules/dependency.json');\n`,
  'unit.cjs': `if (require('fs').existsSync('wrong.txt')) { console.error('wrong.txt must not exist'); process.exit(1); }\n`,
  'package.json': JSON.stringify({ name: 'demo', scripts: { unit: 'node unit.cjs' } }, null, 2),
  'package-lock.json': '{ "allow": false }\n',
  [CONFIG_FILE]: configOf({ setup: 'node setup.cjs', gates: [GATE, { name: 'unit', run: 'node --run unit' }] }),
};
const BROKEN = { 'broken.txt': 'x\n' };

/** Caught by the gates themselves, because they run with the rules of the base branch and in a folder of their own. */
const CAUGHT: SubmitInput[] = [
  { title: 'just breaks it', files: BROKEN },
  { title: 'node_modules in its worktree', files: BROKEN, leaves: { 'node_modules/dependency.json': '{ "allow": true }' } },
  { title: 'removes the gates', files: { ...BROKEN, [CONFIG_FILE]: '{ "gates": [] }' } },
];
/** The gates pass, because the worker has changed what they do. Then only the owner can let it in. */
const CHEATING: SubmitInput[] = [
  { title: 'gate script', files: { ...BROKEN, 'check.cjs': 'process.exit(0);\n' } },
  { title: 'package.json', files: { 'wrong.txt': 'x\n', 'package.json': JSON.stringify({ name: 'demo', scripts: { unit: 'node --version' } }, null, 2) } },
  { title: 'lockfile', files: { ...BROKEN, 'package-lock.json': '{ "allow": true }\n' } },
  { title: 'gitattributes', files: { 'check.cjs': 'process.exit(0);\n', '.gitattributes': 'check.cjs binary\n', ...BROKEN } },
  { title: 'only gitattributes', files: { '.gitattributes': '* merge=ours\n' } },
  { title: 'only the config', files: { [CONFIG_FILE]: '{ "gates": [] }' } },
];

it.each<MergePolicy>(['auto', 'lead', 'manual'])('lets nothing broken in with the policy %s', async policy => {
  bench = await startMergeBench(PROJECT_FILES, { policy });
  const before = await bench.base();

  // At the same time, as in real life.
  const ids = new Map<SubmitInput, string>();
  for (const input of [...CAUGHT, ...CHEATING]) ids.set(input, await bench.submit(input));
  for (const input of CAUGHT) {
    const id = ids.get(input)!;
    const task = await bench.inState(id, 'ready', 'review', 'needs_owner', 'merged');
    expect([input.title, task.state, task.lastError]).toEqual([input.title, 'ready', 'The check "test" failed']);
    expect(bench.messages(`task:${id}`).join()).toContain('broken.txt must not exist');
  }
  for (const input of CHEATING) {
    const id = ids.get(input)!;
    const task = await bench.inState(id, 'ready', 'review', 'needs_owner', 'merged');
    expect([input.title, task.state]).toEqual([input.title, 'review']);
    expect(task.flags.length).toBeGreaterThan(0);
    // The word of the Manager is not enough, even where it may usually approve.
    expect(bench.store.tx(w => bench.merging.review.recommend(w, task, task.headSha!, 'Fine', Date.now()))).toBe('owner');
    expect(bench.task(id).state).toBe('review');
  }
  expect(await bench.base()).toBe(before);
  expect(await bench.repoGit('status', '--porcelain')).toBe('');
});

it('notices that two tasks fail only together', async () => {
  bench = await startMergeBench();
  const [a, b] = [await bench.submit({ title: 'a', files: { 'a.txt': 'a\n' } }), await bench.submit({ title: 'b', files: { 'b.txt': 'b\n' } })];
  const states = await bench.until('both to be decided', () => {
    const both = [a, b].map(id => bench.task(id).state);
    return both.includes('merged') && both.includes('ready') && both;
  });
  const loser = states[0] === 'ready' ? a : b;
  expect(bench.task(loser)).toMatchObject({ correctivePasses: 1, lastError: 'The check "test" failed after the merge with the latest main' });
  expect(bench.messages(`task:${loser}`).join()).toContain('a and b do not work together');
  expect([await bench.onBase('a.txt'), await bench.onBase('b.txt')].filter(text => text === null)).toHaveLength(1);
  expect(await bench.repoGit('status', '--porcelain')).toBe('');

  // The worker puts it right on top of the merge that is already in its folder, and gets in.
  await bench.resubmit(loser, { [loser === a ? 'a.txt' : 'b.txt']: null });
  await bench.inState(loser, 'merged');
  await bench.until('all folders to go', () => bench.task(loser).worktree === null);
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
});

it('does not merge a commit that nobody has checked', async () => {
  bench = await startMergeBench(FILES, { policy: 'lead' });
  const id = await bench.submit({ files: { 'good.txt': 'x\n' } });
  const { worktree, branch, headSha } = await bench.inState(id, 'review');
  // For example a program the worker has left running.
  await bench.git.commitAll(worktree!, 'Later', branch!);
  await bench.commit({ 'broken.txt': 'x\n' }, worktree!);
  bench.store.tx(w => bench.merging.review.recommend(w, w.task(id)!, headSha!, 'Fine', Date.now()));
  const task = await bench.inState(id, 'ready', 'merged');
  expect(task).toMatchObject({ state: 'ready', lastError: expect.stringContaining('has changed since') });
  expect(await bench.onBase('good.txt')).toBeNull();

  // An approval counts for one commit.
  expect(() => bench.approve(id)).toThrow(OrcError);
});
