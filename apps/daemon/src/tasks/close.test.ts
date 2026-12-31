import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, type Id, type TaskAction, type TaskRecord } from '@orc/contracts';
import { startMergeBench } from '../merging/testing/merge-bench.ts';
import { newKey, testPlatform, waitFor } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';
import { idle, manager, say, startTeam, submit, worker, type TeamBench } from '../testing/team-bench.ts';
import { createClosing, type Look } from './close.ts';
import type { Questions } from './questions.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const unchanging = worker(submit('All links work already'));
const act = (id: Id, body: TaskAction) => bench.browser.call('taskAction', { params: { id }, body });
const inFolder = ({ worktree }: TaskRecord, ...args: string[]) => runGit(testPlatform(bench.dir), worktree!, ...args);
const folderGone = (id: Id) => bench.until('the folder to go', () => bench.task(id).worktree === null);
const progress = () => bench.app.store.read.projectView(bench.projectId)?.progress;
/** The code and text with which a request was refused. Null when it was not. */
const refusal = (request: Promise<unknown>): Promise<string | null> =>
  request.then(
    () => null,
    (error: Error) => {
      const { code, message } = JSON.parse(error.message.slice(error.message.indexOf('{'))).error;
      return `${code}: ${message}`;
    },
  );
/** What must never exist for a task that is closed. */
const expectNoClaims = (id: Id): void => {
  const { read } = bench.app.store;
  expect(bench.task(id)).toMatchObject({ state: 'closed', headSha: null, mergeSha: null, mergeRecorded: false });
  expect(read.gateRuns({ taskId: id })).toEqual([]);
  expect(read.events(0, 100_000).filter(({ type }) => type.startsWith('approval.') || type.startsWith('merge.') || type.startsWith('gate.'))).toEqual([]);
  expect(progress()).toMatchObject({ merged: 0 });
};
/** A Manager in the middle of a turn. */
const lead = async (): Promise<Id> => {
  await bench.say('Go');
  const session = await waitFor('the lead', () => bench.app.store.read.openLeadSession(bench.projectId));
  await waitFor('its turn', () => bench.app.store.read.runningTurn(session.id) && bench.events('turn.text').some(event => event.sessionId === session.id));
  return session.id;
};

describe('closing', () => {
  it('by the Manager ends the task, and lets those start that depend on it', async () => {
    bench = await startTeam([manager(...idle), unchanging]);
    // Even where every commit would merge by itself.
    await bench.commit({ [CONFIG_FILE]: JSON.stringify({ gates: [{ name: 'test', run: 'node -e 1' }] }) });
    await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: 'auto' } });
    const session = await lead();
    const first = await bench.addTask({ title: 'Look for dead links' });
    const next = await bench.addTask({ title: 'Next', dependsOn: [first] });
    const other = await bench.addTask({ title: 'Has to wait', dependsOn: [first, next] });
    const { branch, baseSha } = await bench.inState(first, 'review');
    expect(bench.task(next).state).toBe('ready');

    const input = { taskId: first, note: 'I read the summary, all links work' };
    const answer = await bench.call(session, 'close_task', input, 7);
    expect(answer).toMatchObject({ ok: true, value: { id: first, state: 'closed', note: expect.stringContaining('Tasks that waited for it start by themselves.') } });
    expect(bench.task(other).state).toBe('ready');
    expectNoClaims(first);
    // A repeat gets the same answer, although the task could not be closed a second time.
    expect(await bench.call(session, 'close_task', input, 7)).toEqual(answer);
    expect(await bench.call(session, 'close_task', input, 8)).toMatchObject({ ok: false });

    await bench.inState(next, 'review');
    await folderGone(first);
    expect(await bench.git('rev-parse', branch!)).toBe(baseSha);
    const { messages } = await bench.browser.call('getTask', { params: { id: first } });
    expect(messages).toContainEqual(expect.objectContaining({ sender: 'lead', recipient: 'owner', body: input.note }));
    expect(bench.app.store.read.openTaskSession(first)).toBeNull();
    expect(progress()).toEqual({ merged: 0, total: 2 });
  });

  it('by the owner lets those start too, and tells the Manager with its next turn', async () => {
    bench = await startTeam([manager(say('Fine')), unchanging]);
    const first = await bench.addTask({ title: 'Look for dead links' });
    await bench.inState(first, 'review');
    const next = await bench.addTask({ title: 'Next', dependsOn: [first] });
    expect(await act(first, { action: 'close' })).toMatchObject({ state: 'closed', headSha: null, mergeSha: null });
    expectNoClaims(first);
    expect(bench.app.store.read.pendingMessages(bench.projectId, 'lead').filter(({ body }) => body.includes('closed it'))).toMatchObject([{ wakes: false }]);
    const told = await bench.until('the review of the next', () => bench.prompts(/closed it/)[0]);
    expect(told).toMatch(/nothing was merged[^]*Look for dead links/);
    expect(told).toContain('Tasks that waited for it start by themselves.');
    await bench.inState(next, 'review');
    await folderGone(first);
  });

  it('is the end: no hold, message, question or other action after it', async () => {
    bench = await startTeam([manager(...idle), unchanging]);
    const session = await lead();
    const id = await bench.addTask();
    await bench.inState(id, 'review');
    await bench.browser.call('createHold', { body: { kind: 'owner_paused', projectId: bench.projectId, taskId: id } });
    await act(id, { action: 'close' });
    expect(bench.app.store.read.activeHolds({ taskId: id }, Date.now())).toEqual([]);

    expect(await refusal(bench.browser.call('createHold', { body: { kind: 'owner_paused', projectId: bench.projectId, taskId: id } }))).toMatch(/^conflict/);
    expect(await refusal(bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: `task:${id}`, body: 'Hi', mode: 'queue' } }))).toMatch(/^conflict/);
    expect(await refusal(bench.browser.call('updateTask', { params: { id }, body: { priority: 3 } }))).toMatch(/^conflict/);
    for (const action of ['close', 'cancel', 'retry_merge'] as const) expect(await refusal(act(id, { action }))).toMatch(/^illegal_transition/);
    expect((await bench.call(session, 'ask_owner', { question: 'Q?', taskIds: [id] })).value).toContain('already closed');
    expect((await bench.call(session, 'get_board', {})).value.tasks).toMatchObject([{ id, state: 'closed', headSha: null }]);
  });
});

describe('refuses to close', () => {
  const codeOf = (id: Id) => refusal(act(id, { action: 'close' }));

  it('a task that has a commit, and one that is not in review', async () => {
    bench = await startTeam([manager(...idle), worker({ type: 'write', path: 'a.txt', content: 'x' }, submit())]);
    const session = await lead();
    const id = await bench.addTask();
    await bench.inState(id, 'review');
    const waiting = await bench.addTask({ dependsOn: [id] });
    expect(await codeOf(id)).toMatch(/^rule_broken: This task has a commit/);
    expect(await bench.call(session, 'close_task', { taskId: id, note: 'Done' })).toMatchObject({ ok: false, value: expect.stringContaining('has a commit') });
    expect(await codeOf(waiting)).toMatch(/^illegal_transition/);
    expect(bench.task(id).state).toBe('review');
  });

  it('what has changed in the folder or on the branch since, until that is gone', async () => {
    bench = await startTeam([manager(say('Fine')), unchanging]);
    const id = await bench.addTask();
    const task = await bench.inState(id, 'review');
    const file = path.join(task.worktree!, 'found.txt');
    writeFileSync(file, 'By hand');
    expect(await codeOf(id)).toMatch(/^conflict: .*found\.txt.*Request changes/);
    expect(existsSync(file)).toBe(true);

    await inFolder(task, 'add', '--all');
    await inFolder(task, 'commit', '--quiet', '-m', 'By hand');
    expect(await codeOf(id)).toMatch(/^conflict: The branch .* has commits/);
    // On no branch at all, where only the folder still knows them.
    await inFolder(task, 'checkout', '--quiet', '--detach');
    await inFolder(task, 'branch', '--force', task.branch!, task.baseSha!);
    expect(await codeOf(id)).toMatch(/^conflict: .* other commits than its branch/);
    expect(bench.task(id)).toMatchObject({ state: 'review', worktree: task.worktree });

    await inFolder(task, 'checkout', '--quiet', task.branch!);
    expect(await codeOf(id)).toBeNull();
    await folderGone(id);
  });

  it('and hands what was found to the worker instead, as a commit that is checked', async () => {
    bench = await startTeam([manager(say('Fine')), unchanging]);
    const id = await bench.addTask();
    const { worktree } = await bench.inState(id, 'review');
    writeFileSync(path.join(worktree!, 'found.txt'), 'By hand');
    await act(id, { action: 'request_changes', message: 'There is a file now' });
    const { headSha } = await bench.until('the second result', () => bench.task(id).headSha !== null && bench.task(id));
    expect(await bench.git('show', `${headSha}:found.txt`)).toBe('By hand');
  });

  it('a newer result than the one that was looked at, and one whose folder is just being given back', async () => {
    const merge = await startMergeBench();
    try {
      const { store, git, merging: { review } } = merge;
      const closing = createClosing({ store, newId: () => crypto.randomUUID() }, git, review, { close: () => {} } as unknown as Questions);
      const id = await merge.submit({});
      await merge.inState(id, 'review');
      const close = (look: Look) => store.tx(w => closing.close(w, id, 'lead', look, Date.now()));

      const early = await closing.look(id);
      store.tx(w => {
        review.requestChanges(w, id, 'lead', 'Look again', Date.now());
        w.updateTask(id, { submission: { turnId: 'turn-2', summary: 'There is a problem after all' } }, Date.now());
      });
      await merge.resubmit(id);
      await merge.inState(id, 'review');
      expect(() => close(early)).toThrow(expect.objectContaining({ code: 'stale' }));

      const look = await closing.look(id);
      review.discarding.add(id);
      expect(() => close(look)).toThrow(expect.objectContaining({ code: 'busy' }));
      expect(merge.task(id).state).toBe('review');
      review.discarding.delete(id);
      close(look);
      expect(merge.task(id).state).toBe('closed');
    } finally {
      await merge.dispose();
    }
  });

  it('nothing just because the owner had given the folder back before', async () => {
    bench = await startTeam([manager(say('Fine')), unchanging]);
    const [given, deleted] = [await bench.addTask(), await bench.addTask()];
    await bench.inState(given, 'review');
    const { worktree } = await bench.inState(deleted, 'review');
    await act(given, { action: 'discard_worktree' });
    expect(bench.task(given)).toMatchObject({ worktree: null, headSha: null });
    rmSync(worktree!, { recursive: true });
    expect([await codeOf(given), await codeOf(deleted)]).toEqual([null, null]);
    await folderGone(deleted);
  });
});
