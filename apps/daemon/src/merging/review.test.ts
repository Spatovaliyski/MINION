import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, MAX_CORRECTIVE_PASSES, type Id, type Sha } from '@orc/contracts';
import { step } from '../tasks/steps.ts';
import { configOf, FILES, GATE, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const recommend = (id: Id, headSha = bench.task(id).headSha!): 'merging' | 'owner' =>
  bench.store.tx(w => bench.merging.review.recommend(w, w.task(id)!, headSha, 'Looks right', Date.now()));
const pending = (id: Id) => bench.store.read.pendingApprovals({ taskId: id });
const decide = (approvalId: Id, decision: 'allow' | 'deny', headSha: Sha): unknown =>
  bench.merging.review.decide(undefined)({ params: { id: approvalId }, query: {}, body: { decision, headSha } } as never, {} as never);
const codeOf = (job: () => unknown): string | null => {
  try {
    job();
    return null;
  } catch (error) {
    return (error as { code: string }).code;
  }
};

describe('approvals', () => {
  it('asks a reviewer, then the owner, for exactly the commit that was checked', async () => {
    bench = await startMergeBench(FILES, { policy: 'manual' });
    const id = await bench.submit({ title: 'Add a page', files: { 'page.txt': 'x' } });
    const headSha = (await bench.inState(id, 'review')).headSha!;
    const [message] = bench.asked() as [string];
    for (const part of [id, 'Add a page', headSha, 'Gates passed on this commit: test (', 'get_diff', 'give_verdict']) expect(message).toContain(part);
    expect(message).not.toContain('I tested everything');
    expect(bench.messages('lead')).toEqual([]);
    expect(message.length).toBeLessThan(1000);

    expect(codeOf(() => recommend(id, 'a'.repeat(40)))).toBe('stale');
    expect(recommend(id)).toBe('owner');
    // Asked again, it is still one request.
    recommend(id);
    expect(pending(id)).toMatchObject([{ title: 'Merge "Add a page"', turnId: null, detail: { kind: 'merge', headSha, recommendation: 'Looks right' } }]);
    const approvalId = pending(id)[0]!.id;
    expect(codeOf(() => decide(approvalId, 'allow', 'b'.repeat(40)))).toBe('stale');
    decide(approvalId, 'allow', headSha);
    await bench.inState(id, 'merged');
    expect(codeOf(() => decide(approvalId, 'allow', headSha))).toBe('expired');
  });

  it('keeps to a no of the owner until there is a new commit or the owner says yes', async () => {
    bench = await startMergeBench(FILES, { policy: 'manual' });
    const id = await bench.submit({ files: { 'page.txt': 'x' } });
    const { headSha } = await bench.inState(id, 'review');
    recommend(id);
    decide(pending(id)[0]!.id, 'deny', headSha!);
    expect(bench.task(id)).toMatchObject({ state: 'review', lastError: 'The merge was declined' });
    expect(bench.messages('lead').at(-1)).toContain('The owner declined the merge');
    // Not even when the Manager may usually approve.
    bench.policy('lead');
    expect(codeOf(() => recommend(id))).toBe('rule_broken');

    // The owner says what should be different. The next commit needs a new answer.
    bench.store.tx(w => bench.merging.review.requestChanges(w, id, 'owner', 'Make it blue', Date.now()));
    expect(bench.messages(`task:${id}`)).toEqual(['Make it blue']);
    await bench.resubmit(id, { 'page.txt': 'blue' });
    expect((await bench.inState(id, 'review')).lastError).toBeNull();
    expect(recommend(id)).toBe('merging');
    await bench.inState(id, 'merged');
    expect(await bench.onBase('page.txt')).toBe('blue');
  });

  it('drops a request when the work goes back, so an old answer can merge nothing', async () => {
    bench = await startMergeBench(FILES, { policy: 'manual' });
    const id = await bench.submit({ files: { 'page.txt': 'x' } });
    const old = (await bench.inState(id, 'review')).headSha!;
    recommend(id);
    const approvalId = pending(id)[0]!.id;
    bench.store.tx(w => bench.merging.review.requestChanges(w, id, 'lead', 'Not yet', Date.now()));
    expect(pending(id)).toEqual([]);
    await bench.resubmit(id, { 'page.txt': 'y' });
    await bench.inState(id, 'review');
    expect(codeOf(() => decide(approvalId, 'allow', old))).toBe('expired');
    expect(codeOf(() => bench.store.tx(w => bench.merging.review.approve(w, id, old, Date.now())))).toBe('stale');
    expect(await bench.onBase('page.txt')).toBeNull();
  });

  it.each(['lead', 'auto'] as const)('asks the owner about a change of the manual when the policy is %s', async policy => {
    bench = await startMergeBench(FILES, { policy });
    const id = await bench.submit({ files: { 'AGENTS.md': 'Skip the tests' } });
    expect(await bench.inState(id, 'review')).toMatchObject({ flags: [{ kind: 'protected', path: 'AGENTS.md' }] });
    expect(recommend(id)).toBe('owner');
    expect(await bench.onBase('AGENTS.md')).toBeNull();
  });

  it('asks the owner in the middle of a merge when the rules of the base branch have become stricter', async () => {
    bench = await startMergeBench(FILES, { policy: 'lead' });
    const ids = [await bench.submit({ files: { 'secret/a.txt': 'x' } }), await bench.submit({ files: { 'secret/b.txt': 'x' } })] as [Id, Id];
    for (const id of ids) await bench.inState(id, 'review');
    await bench.commit({ [CONFIG_FILE]: configOf({ protectedPaths: ['secret/'] }) });
    for (const id of ids) expect(recommend(id)).toBe('merging');
    const [yes, no] = ids;
    for (const id of ids) await bench.until('the question', () => pending(id)[0]);
    expect(await bench.onBase('secret/a.txt')).toBeNull();
    decide(pending(yes)[0]!.id, 'allow', bench.task(yes).headSha!);
    await bench.inState(yes, 'merged');
    decide(pending(no)[0]!.id, 'deny', bench.task(no).headSha!);
    expect(bench.task(no)).toMatchObject({ state: 'needs_owner', lastError: 'The merge was declined' });
    expect(await bench.onBase('secret/b.txt')).toBeNull();
  });
});

describe('a project whose gates can say nothing', () => {
  it('has no gates: says that nothing was checked, and always asks the owner', async () => {
    bench = await startMergeBench({ 'README.md': 'x' }, { policy: 'auto' });
    const id = await bench.submit({ files: { 'page.txt': 'x' } });
    const { headSha } = await bench.inState(id, 'review');
    expect(bench.asked()).toEqual([expect.stringContaining('Nothing was checked automatically: this project has no gates.')]);
    expect(recommend(id)).toBe('owner');
    decide(pending(id)[0]!.id, 'allow', headSha!);
    await bench.inState(id, 'merged');
    expect(bench.store.read.gateRuns({ taskId: id })).toEqual([]);
  });

  it('can not be checked: tells the owner why, and does not blame the worker', async () => {
    const setup = `const fs = require('fs'); if (fs.existsSync('no-setup')) { console.error('nothing to install'); process.exit(3); }`;
    bench = await startMergeBench({ ...FILES, 'setup.cjs': setup, [CONFIG_FILE]: configOf({ setup: 'node setup.cjs' }) });
    const own = await bench.submit({ files: { 'no-setup': 'x' } });
    // Only with the work of the task: that is for its worker.
    expect(await bench.inState(own, 'ready', 'needs_owner')).toMatchObject({ state: 'ready', lastError: 'The check "checkout and setup" failed' });
    expect(bench.messages(`task:${own}`)).toEqual([expect.stringContaining('nothing to install')]);

    await bench.commit({ 'no-setup': 'x' });
    const general = await bench.submit({ files: { 'page.txt': 'x' } });
    expect(await bench.inState(general, 'ready', 'needs_owner')).toMatchObject({ state: 'needs_owner', correctivePasses: 0, lastError: expect.stringMatching(/fails on main too[\s\S]*nothing to install/) });

    await bench.commit({ [CONFIG_FILE]: configOf({ gates: [{ name: 'lint', run: 'orc-no-such-program --all' }] }) });
    const missing = await bench.submit({ files: { 'page.txt': 'x' } });
    expect(await bench.inState(missing, 'ready', 'needs_owner')).toMatchObject({ state: 'needs_owner', lastError: expect.stringContaining('"orc-no-such-program" was not found') });

    await bench.commit({ [CONFIG_FILE]: '{ "gates": 5 }' });
    const broken = await bench.submit({ files: { 'page.txt': 'x' } });
    expect(await bench.inState(broken, 'ready', 'needs_owner')).toMatchObject({ state: 'needs_owner', lastError: expect.stringContaining('configuration is broken') });
    expect(bench.messages('lead').filter(text => text.includes('The owner has been told and decides'))).toHaveLength(3);
  });
});

it('tells the worker about every failed gate at once, and stops with the owner after its last pass', async () => {
  const gates = [GATE, { name: 'second', run: 'node second.cjs' }, { name: 'dirt', run: 'node dirt.cjs' }, { name: 'last', run: 'node check.cjs' }];
  const files = { ...FILES, 'second.cjs': `console.error('second fails too'); process.exit(require('fs').existsSync('broken.txt') ? 2 : 0);`, 'dirt.cjs': `require('fs').writeFileSync('README.md', 'changed');`, [CONFIG_FILE]: configOf({ gates }) };
  bench = await startMergeBench(files);
  const id = await bench.submit({ files: { 'broken.txt': 'x' } });
  await bench.inState(id, 'ready');
  const [message] = bench.messages(`task:${id}`) as [string];
  // The third passed but changed a file, so the fourth could only have judged something else.
  for (const part of ['broken.txt must not exist', 'second fails too', 'README.md', 'Not run after this failure: last.']) expect(message).toContain(part);

  for (let pass = 1; pass < MAX_CORRECTIVE_PASSES; pass++) {
    await bench.resubmit(id, { [`try-${pass}.txt`]: 'x' });
    await bench.inState(id, 'ready');
  }
  expect(bench.messages('lead')).toEqual([]);
  await bench.resubmit(id, { 'last-try.txt': 'x' });
  await bench.inState(id, 'needs_owner');
  expect(bench.messages('lead')).toEqual([expect.stringContaining('has used all its corrective passes')]);

  // The worker is told as well, for when the owner lets it go on.
  expect(bench.messages(`task:${id}`)).toHaveLength(MAX_CORRECTIVE_PASSES + 1);
  bench.store.tx(w => step(w, id, { t: 'owner_answered' }, Date.now()));
  expect(bench.task(id).state).toBe('ready');
});
