import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRecord, Id, PushChoice, PushView, Sha } from '@orc/contracts';
import type { Git } from '@orc/git';
import { FILES, PROJECT, startMergeBench, type MergeBench, type RunOptions } from '../merging/testing/merge-bench.ts';
import { runGit } from '../testing/git.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
let bare: string;
let base: Sha;
afterEach(async () => {
  await bench?.dispose();
});

const start = async (options: RunOptions & { policy?: 'manual' | 'lead' | 'auto' } = {}) => {
  bench = await startMergeBench(FILES, { policy: 'manual', ...options });
  bare = path.join(bench.dir, 'remote.git');
  await runGit(bench.platform, bench.dir, 'clone', '--quiet', '--bare', bench.repo, bare);
  await bench.repoGit('remote', 'add', 'origin', bare);
  await bench.repoGit('fetch', '--quiet', 'origin');
  await bench.repoGit('branch', '--quiet', '--set-upstream-to=origin/main', 'main');
  base = await bench.base();
};
const there = () => runGit(bench.platform, bare, 'rev-parse', 'main');
const answer = <T>(name: 'getPush' | 'push', body?: unknown) => bench.pushing.handlers[name]!({ params: { id: PROJECT }, query: {}, body } as never, {} as never) as Promise<T>;
const view = () => answer<PushView>('getPush');
const choice = async (): Promise<PushChoice> => {
  const { headSha, list, remote } = await view();
  return { headSha: headSha!, fromSha: list.fromSha, remote: remote! };
};
const request = (): ApprovalRecord | undefined => bench.store.read.pendingApprovals({ projectId: PROJECT }).find(({ detail }) => detail.kind === 'push');
const pushOf = (approval = request()!) => {
  if (approval.detail.kind !== 'push') throw new Error('not a push');
  return approval.detail;
};
const decide = (decision: 'allow' | 'deny', approval = request()!) =>
  bench.pushing.decide(undefined)({ params: { id: approval.id }, query: {}, body: { decision, headSha: pushOf(approval).headSha } } as never, {} as never);
const ask = async (reason: string | null = null) => {
  const job = await bench.pushing.request(PROJECT, reason);
  return bench.store.tx(w => job(w, Date.now()));
};
const auto = () => bench.store.tx(w => w.updateProject(PROJECT, { pushPolicy: 'auto' }));
/** Handed in, checked, approved and merged. */
const merge = async (file: string, push?: PushChoice): Promise<Id> => {
  const id = await bench.submit({ title: `Add ${file}`, files: { [file]: 'x' } });
  await bench.inState(id, 'review');
  bench.store.tx(w => bench.merging.review.approve(w, id, w.task(id)!.headSha!, Date.now(), push));
  await bench.inState(id, 'merged');
  return id;
};
const settled = () => bench.until('nothing left to push', () => bench.store.read.push(PROJECT).state !== 'wanted' && bench.store.read.push(PROJECT).due === null);
const mergeSha = (id: Id) => bench.task(id).mergeSha!;

it('pushes several tasks that merge together once, all of them as its own work', async () => {
  await start();
  auto();
  const ids = [await bench.submit({ files: { '1.txt': 'x' } }), await bench.submit({ files: { '2.txt': 'x' } }), await bench.submit({ files: { '3.txt': 'x' } })];
  for (const id of ids) await bench.inState(id, 'review');
  // From another computer, so the merges are real ones.
  await bench.commit({ 'theirs.txt': 'x' });
  await bench.repoGit('push', '--quiet', 'origin', 'main');
  ids.forEach(bench.approve);
  for (const id of ids) await bench.inState(id, 'merged');
  await settled();
  expect(await there()).toBe(await bench.base());
  expect(request()).toBeUndefined();
  expect(bench.logged.filter(entry => (entry as unknown[])[1] === 'Pushed')).toHaveLength(1);
});

describe('with "I approve and push"', () => {
  it('pushes nothing by itself, and says what waits, the commits of the owner among it', async () => {
    await start({ policy: 'auto' });
    const id = await bench.submit({ title: 'Add a page', files: { 'page.txt': 'x' } });
    await bench.inState(id, 'merged');
    const own = await bench.commit({ 'own.txt': 'x' });
    await settled();
    expect(await there()).toBe(base);
    expect(request()).toBeUndefined();
    const { list, taskIds, headSha, state, remote } = await view();
    expect({ headSha, state, remote, taskIds }).toEqual({ headSha: own, state: 'idle', remote: { name: 'origin', address: bare, branch: 'main' }, taskIds: [id] });
    expect(list).toMatchObject({ fromSha: base, others: 1 });
    expect(list.commits[0]).toEqual({ sha: own, title: 'By the owner', taskId: null });
    expect(list.commits.slice(1).every(({ taskId }) => taskId === id)).toBe(true);

    // The button pushes what was shown, and not what has come since.
    const shown = await choice();
    await bench.commit({ 'later.txt': 'x' });
    await answer('push', shown);
    await settled();
    expect(await there()).toBe(own);
    expect(await view()).toMatchObject({ state: 'idle', failure: null, taskIds: [], list: { count: 1, others: 1 } });
  });

  it('pushes after an approval with a push, also when the app was ended before the merge', async () => {
    await start();
    const id = await bench.submit({ title: 'Add a page', files: { 'page.txt': 'x' } });
    const { headSha } = await bench.inState(id, 'review');
    const shown = await choice();
    await bench.merging.stop();
    bench.store.tx(w => bench.merging.review.approve(w, id, headSha!, Date.now(), shown));
    expect(await there()).toBe(base);
    await bench.reopen();
    await bench.inState(id, 'merged');
    await bench.until('the push', () => bench.store.read.events(0, 100_000).filter(({ type }) => type === 'push.changed').length > 1);
    await settled();
    expect(await there()).toBe(mergeSha(id));
    expect(bench.store.read.pushWish(id, headSha!)).toBeNull();
  });

  it('forgets that wish when the approval is over or the merge fails', async () => {
    await start();
    // Each is fine alone, but not together.
    const first = await bench.submit({ files: { 'a.txt': 'x' } });
    const second = await bench.submit({ files: { 'b.txt': 'x' } });
    for (const id of [first, second]) await bench.inState(id, 'review');
    const shown = await choice();
    bench.approve(first);
    await bench.inState(first, 'merged');
    const { headSha } = bench.task(second);
    bench.store.tx(w => bench.merging.review.approve(w, second, headSha!, Date.now(), shown));
    await bench.inState(second, 'ready');
    // Its next commit was approved without a push.
    await bench.resubmit(second, { 'b.txt': null, 'c.txt': 'x' });
    await bench.inState(second, 'review');
    bench.approve(second);
    await bench.inState(second, 'merged');
    await settled();
    expect(await there()).toBe(base);
    expect(request()).toBeUndefined();
  });

  it('asks again when other work has landed that the owner had not seen with their approval', async () => {
    await start();
    const [first, second] = [await bench.submit({ title: 'First', files: { 'one.txt': 'x' } }), await bench.submit({ title: 'Second', files: { 'two.txt': 'x' } })];
    for (const id of [first, second]) await bench.inState(id, 'review');
    const shown = await choice();
    bench.approve(first);
    await bench.inState(first, 'merged');
    bench.store.tx(w => bench.merging.review.approve(w, second, w.task(second)!.headSha!, Date.now(), shown));
    await bench.inState(second, 'merged');
    await bench.until('the request', request);
    expect(await there()).toBe(base);
    expect(pushOf()).toMatchObject({ headSha: mergeSha(second), why: 'moved', others: 0 });
    // A no holds, also for the next approval with a push.
    decide('deny');
    await merge('three.txt', shown);
    await bench.until('the next request', request);
    expect(await there()).toBe(base);
    decide('allow');
    await settled();
    expect(await there()).toBe(await bench.base());
  });
});

describe('with "Push by itself"', () => {
  it('pushes after every merge, and asks once the owner has commits of their own there', async () => {
    await start({ policy: 'auto' });
    auto();
    for (const name of ['one', 'two']) {
      const id = await bench.submit({ title: name, files: { [`${name}.txt`]: 'x' } });
      await bench.inState(id, 'merged');
      await settled();
      expect(await there()).toBe(mergeSha(id));
    }
    const before = await there();
    await bench.commit({ 'own.txt': 'x' });
    const id = await bench.submit({ title: 'three', files: { 'three.txt': 'x' } });
    await bench.inState(id, 'merged');
    await bench.until('the request', request);
    expect(pushOf()).toMatchObject({ why: 'own_commits', others: 1, headSha: mergeSha(id) });
    expect(await there()).toBe(before);
    decide('allow');
    await settled();
    expect(await there()).toBe(mergeSha(id));
  });

  it('tries again when the remote is away, but not after a refusal, and leaves the merge alone', async () => {
    let now = Date.now();
    const problems: ('unreachable' | 'refused')[] = ['unreachable', 'unreachable', 'refused'];
    let tries = 0;
    const wrapGit = (git: Git): Git => ({ ...git, push: async (...args) => (problems[tries++] ? { ok: false, problem: problems[tries - 1]!, detail: 'remote: your key ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa' } : git.push(...args)) });
    await start({ policy: 'auto', clock: () => now, wrapGit });
    auto();
    const id = await bench.submit({ files: { 'one.txt': 'x' } });
    await bench.inState(id, 'merged');
    for (const attempts of [1, 2]) {
      await bench.until(`try ${attempts}`, () => bench.store.read.push(PROJECT).attempts === attempts);
      expect((await view()).state).toBe('retrying');
      now += 10 * 60_000;
    }
    await bench.until('the end', () => bench.store.read.push(PROJECT).state === 'failed');
    now += 60 * 60_000;
    await new Promise(done => setTimeout(done, 6_000));
    expect(tries).toBe(3);
    const failed = await view();
    expect(failed).toMatchObject({ state: 'failed', failure: { problem: 'refused' }, taskIds: [id] });
    expect(bench.logged).toContainEqual(['warn', 'A push did not work', expect.objectContaining({ problem: 'refused' })]);
    expect(JSON.stringify([failed, bench.logged, bench.store.read.events(0, 100_000)])).not.toContain('ghp_');
    expect(bench.task(id).state).toBe('merged');
    await answer('push', await choice());
    await settled();
    expect(await there()).toBe(mergeSha(id));
  });

  it('stops with the setting', async () => {
    const wrapGit = (git: Git): Git => ({ ...git, push: async () => ({ ok: false, problem: 'unreachable', detail: null }) });
    await start({ policy: 'auto', wrapGit });
    auto();
    await bench.inState(await bench.submit({ files: { 'one.txt': 'x' } }), 'merged');
    await bench.until('the first try', () => bench.store.read.push(PROJECT).attempts === 1);
    bench.store.tx(w => {
      w.updateProject(PROJECT, { pushPolicy: 'ask' });
      w.emit({ type: 'project.updated', payload: { project: w.projectView(PROJECT)! }, projectId: PROJECT, at: Date.now() });
    });
    expect(bench.store.read.push(PROJECT).state).toBe('idle');
  });
});

it('looks at the remote before it repeats a push that the app did not live to note', async () => {
  let pushes = 0;
  // It gets there, and then the app is gone.
  const wrapGit = (git: Git): Git => ({
    ...git,
    push: async (...args) => {
      pushes++;
      const { signal } = args[3];
      // Listens from the start: the app can be stopped as soon as the remote has it, while Git still ends.
      const stopped = new Promise(resolve => signal.addEventListener('abort', resolve));
      await git.push(...args).catch(() => {});
      await stopped;
      return { ok: false, problem: 'failed', detail: null };
    },
  });
  await start({ policy: 'auto', wrapGit });
  auto();
  const id = await bench.submit({ files: { 'one.txt': 'x' } });
  await bench.inState(id, 'merged');
  for (let tries = 0; (await there()) === base; tries++) {
    if (tries > 200) throw new Error('never pushed');
    await new Promise(done => setTimeout(done, 100));
  }
  const results: unknown[] = [];
  await bench.reopen({ wrapGit: git => ({ ...git, push: async (...args) => (results.push(await git.push(...args)), results.at(-1) as never) }) });
  await settled();
  expect([pushes, results]).toEqual([1, [{ ok: true, already: true }]]);
  expect(await view()).toMatchObject({ state: 'idle', taskIds: [] });
});

describe('a request of the Manager', () => {
  it('waits for the owner, once, and pushes only what they saw', async () => {
    await start();
    const id = await merge('one.txt');
    expect(await ask('The page is ready')).toMatchObject({ status: 'waiting_for_owner' });
    const first = request()!;
    expect(first).toMatchObject({ turnId: null, taskId: null, title: 'Push main to origin' });
    expect(pushOf()).toMatchObject({ why: 'manager', reason: 'The page is ready', headSha: mergeSha(id), others: 0 });
    // Meanwhile the base branch has moved on.
    await merge('two.txt');
    expect(await ask()).toMatchObject({ status: 'waiting_for_owner' });
    expect(request()!.id).toBe(first.id);
    expect(await there()).toBe(base);

    decide('allow');
    await settled();
    expect(await there()).toBe(mergeSha(id));
    expect(bench.messages('lead').at(-1)).toContain('The push you asked for is done');
    expect(bench.store.read.pendingMessages(PROJECT, 'lead').find(({ idempotencyKey }) => idempotencyKey.startsWith('pushed:'))?.wakes).toBe(false);
    expect(() => decide('allow', first)).toThrow('no longer');
  });

  it('is told of a no, which pushes nothing', async () => {
    await start();
    await merge('one.txt');
    await ask();
    decide('deny');
    await settled();
    expect(await there()).toBe(base);
    expect(bench.messages('lead').at(-1)).toContain("doesn't want to push now");
  });

  it('shows a new list when more would go than the owner saw', async () => {
    await start();
    const first = await merge('one.txt');
    await answer('push', await choice());
    await settled();
    const second = await merge('two.txt');
    await ask();
    await runGit(bench.platform, bare, 'update-ref', 'refs/heads/main', base);
    decide('allow');
    await bench.until('another request', request);
    expect(await there()).toBe(base);
    expect(pushOf()).toMatchObject({ why: 'changed', fromSha: base, headSha: mergeSha(second) });
    expect(pushOf().commits.map(({ taskId }) => taskId)).toEqual(expect.arrayContaining([first, second]));
  });

  it('says at once when there is nothing to push or no place for it', async () => {
    await start();
    expect(await ask()).toMatchObject({ status: 'nothing_to_push' });
    await bench.repoGit('branch', '--quiet', '--unset-upstream', 'main');
    expect(await ask()).toMatchObject({ status: 'not_possible', note: expect.stringContaining('follows no branch') });
    await bench.repoGit('remote', 'remove', 'origin');
    expect(await ask()).toMatchObject({ status: 'not_possible', note: expect.stringContaining('no remote') });
    expect(await view()).toMatchObject({ remote: null, problem: 'no_remote', list: { count: 0 } });
  });
});

describe('the permission of a task', () => {
  it('lets the Manager push once without asking', async () => {
    await start();
    const id = await bench.submit({ files: { 'one.txt': 'x' } });
    await bench.inState(id, 'review');
    await bench.pushing.allow(id, true);
    bench.approve(id);
    await bench.inState(id, 'merged');
    // It is no wish: nothing goes before the Manager asks.
    expect(await there()).toBe(base);
    expect(await ask()).toMatchObject({ status: 'pushing' });
    expect(bench.task(id).mayPush).toBe(false);
    await settled();
    expect(await there()).toBe(mergeSha(id));
    await expect(bench.pushing.allow(id, true)).rejects.toThrow('does not wait to be pushed');
    await merge('two.txt');
    expect(await ask()).toMatchObject({ status: 'waiting_for_owner' });
  });

  it.each(['another task', 'the owner'])('is not enough with a commit of %s', async who => {
    await start();
    if (who === 'the owner') await bench.commit({ 'own.txt': 'x' });
    else await merge('other.txt');
    const id = await merge('one.txt');
    await bench.pushing.allow(id, true);
    expect(await ask()).toMatchObject({ status: 'waiting_for_owner' });
    expect(pushOf()).toMatchObject({ why: 'mixed', others: who === 'the owner' ? 1 : 0 });
    expect(await there()).toBe(base);
  });

  it('can be taken back', async () => {
    await start();
    const id = await merge('one.txt');
    await bench.pushing.allow(id, true);
    await bench.pushing.allow(id, false);
    expect(await ask()).toMatchObject({ status: 'waiting_for_owner' });
    expect(pushOf().why).toBe('manager');
  });
});
