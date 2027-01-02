import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../testing/bench.ts';
import { idle, manager, say, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const quiet = manager(say('Fine'));
const busy = worker(...idle);
const done = worker(write('a.txt', 'Content\n'), submit());
type ActionInput = Parameters<TeamBench['browser']['call']>[1];
const act = async (id: string, body: Record<string, unknown>) => {
  const { status, json } = await bench.browser.ask('taskAction', { params: { id }, body } as unknown as ActionInput as never);
  return { status, json, code: json?.error?.code as string | undefined };
};
const workerTurn = (id: string) => waitFor('the worker', () => bench.app.store.read.openTaskSession(id) && bench.events('turn.text').some(event => bench.app.store.read.session(event.sessionId!)?.taskId === id), 20_000);
const missing = 'a'.repeat(40);

describe('reviews', () => {
  it("records the owner's approval of exactly one commit and merges it", async () => {
    bench = await startTeam([quiet, done]);
    const id = await bench.addTask();
    expect((await bench.browser.ask('taskDiff', { params: { id }, query: {} })).status).toBe(404);
    expect((await act(id, { action: 'approve_merge', headSha: missing })).status).toBe(409);
    const { headSha } = await bench.inState(id, 'review');

    expect(await act(id, { action: 'approve_merge', headSha: missing })).toMatchObject({ code: 'stale' });
    for (let i = 0; i < 2; i++) expect((await act(id, { action: 'approve_merge', headSha })).status).toBe(200);
    expect(bench.app.store.read.mergeApproval(id, headSha!)).not.toBeNull();
    expect(bench.events('approval.resolved')).toHaveLength(1);
    await bench.inState(id, 'merged');
    expect(await bench.git('show', 'HEAD:a.txt')).toBe('Content');
    expect(await act(id, { action: 'retry_merge' })).toMatchObject({ code: 'illegal_transition' });

    const diff = await bench.browser.call('taskDiff', { params: { id }, query: {} });
    expect(diff).toMatchObject({ headSha, files: [{ path: 'a.txt', status: 'A', added: 1 }], patch: expect.stringContaining('+Content'), flags: [] });
    expect(await bench.browser.call('getTask', { params: { id } })).toMatchObject({ task: { id, state: 'merged' }, submissionSummary: 'Did it' });
  });

  it('answers the request of the Manager, for the commit that the owner saw', async () => {
    let asked = false;
    bench = await startTeam([
      manager({
        type: 'next',
        steps: () => {
          const task = bench.tasks()[0];
          if (asked || task?.state !== 'review') return [say('Waiting')];
          asked = true;
          return [{ type: 'mcp', tool: 'approve_task', input: { taskId: task.id, headSha: task.headSha, note: 'Good work' } }];
        },
      }),
      done,
    ]);
    const id = await bench.addTask();
    const approval = await bench.until('the request', () => bench.app.store.read.pendingApprovals({ taskId: id })[0]);
    expect(approval.detail).toMatchObject({ kind: 'merge', recommendation: 'Good work' });
    const decide = (body: Record<string, unknown>) => bench.browser.ask('decideApproval', { params: { id: approval.id }, body } as never);
    expect((await decide({ decision: 'allow', headSha: missing })).json.error.code).toBe('stale');
    expect((await decide({ decision: 'allow', headSha: bench.task(id).headSha, remember: true })).json.error.code).toBe('rule_broken');
    expect((await decide({ decision: 'deny', headSha: bench.task(id).headSha })).status).toBe(200);
    expect((await decide({ decision: 'allow', headSha: bench.task(id).headSha })).json.error.code).toBe('expired');
    expect(bench.task(id).state).toBe('review');
    expect(bench.app.store.read.pendingMessages(bench.projectId, 'lead')).toMatchObject([{ body: expect.stringContaining('The owner declined the merge'), wakes: false }]);
  });
});

describe('changing a task', () => {
  it('tells a worker that has begun about a new brief, and refuses changes when it is over', async () => {
    let first = true;
    bench = await startTeam([quiet, worker({ type: 'next', steps: () => (first ? ((first = false), idle) : [write('a.txt'), submit()]) })]);
    const id = await bench.addTask();
    await workerTurn(id);
    await bench.browser.call('updateTask', { params: { id }, body: { brief: 'Do it in green', priority: 5 } });
    const session = bench.app.store.read.openTaskSession(id)!;
    await bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: 'interrupt-1', to: `task:${id}`, body: 'Now please', mode: 'interrupt' } });
    await bench.inState(id, 'review');
    const [, second] = bench.fakes.codex.turns;
    expect(second?.request.prompt).toMatch(/Do it in green[^]*Now please/);
    expect(bench.app.store.read.openTaskSession(id)?.id).toBe(session.id);

    expect((await act(id, { action: 'cancel' })).status).toBe(200);
    expect((await bench.browser.ask('updateTask', { params: { id }, body: { priority: 1 } })).status).toBe(409);
    const late = await bench.browser.ask('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: 'too-late-1', to: `task:${id}`, body: 'Hello', mode: 'queue' } });
    expect(late.status).toBe(409);
  });

  it('cancels one at work, keeps what it did, and tells the Manager what depends on it', async () => {
    bench = await startTeam([quiet, worker(write('half.txt'), ...idle)]);
    const id = await bench.addTask({ title: 'First' });
    const next = await bench.addTask({ title: 'Second', dependsOn: [id] });
    await workerTurn(id);
    expect((await act(id, { action: 'discard_worktree' })).code).toBe('busy');
    expect((await act(id, { action: 'cancel' })).status).toBe(200);
    await waitFor('its end', () => !bench.app.store.read.openTaskSession(id), 20_000);
    const task = bench.task(id);
    expect(task.state).toBe('cancelled');
    expect(await bench.git('show', `${task.branch}:half.txt`)).toBe('Written by an agent');
    await bench.until('the Manager', () => bench.prompts(new RegExp(`will never start like this: ${next}`)).length > 0);
    expect(bench.fakes.codex.turns).toHaveLength(1);
  });

  it('starts no merge while the folder is being given back', async () => {
    bench = await startTeam([quiet, done]);
    const id = await bench.addTask();
    const { headSha, worktree } = await bench.inState(id, 'review');
    writeFileSync(path.join(worktree!, 'by-hand.txt'), 'From the owner\n');
    const discarded = act(id, { action: 'discard_worktree' });
    // Git needs much longer than this to commit the file and remove the folder.
    await sleep(30);
    expect((await act(id, { action: 'approve_merge', headSha })).code).toBe('busy');
    expect((await discarded).status).toBe(200);
    expect(bench.task(id)).toMatchObject({ state: 'review', worktree: null });
    expect(bench.app.store.read.pendingApprovals({ taskId: id })).toEqual([]);
    expect((await act(id, { action: 'approve_merge', headSha })).code).toBe('stale');
    await act(id, { action: 'approve_merge', headSha: bench.task(id).headSha });
    await bench.inState(id, 'merged');
    expect(await bench.git('show', 'main:by-hand.txt')).toBe('From the owner');
  });

  it('gives a folder back without losing work, and makes it again when it is needed', async () => {
    bench = await startTeam([quiet, done]);
    const id = await bench.addTask();
    const before = await bench.inState(id, 'review');
    writeFileSync(path.join(before.worktree!, 'by-hand.txt'), 'From the owner\n');

    expect(await act(id, { action: 'discard_worktree' })).toMatchObject({ status: 200, json: { state: 'review' } });
    expect((await act(id, { action: 'discard_worktree' })).status).toBe(200);
    expect(existsSync(before.worktree!)).toBe(false);
    const after = bench.task(id);
    expect(after.worktree).toBeNull();
    expect(after.headSha).not.toBe(before.headSha);
    expect(await bench.git('show', `${after.branch}:by-hand.txt`)).toBe('From the owner');

    await act(id, { action: 'request_changes', message: 'Once more' });
    await bench.until('another turn', () => bench.fakes.codex.turns.length === 2 && bench.task(id).state === 'review');
    expect(existsSync(path.join(bench.task(id).worktree!, 'by-hand.txt'))).toBe(true);
  });
});

describe('the board', () => {
  it('starts nothing that is in the backlog until somebody takes it out', async () => {
    bench = await startTeam([quiet, done]);
    const id = await bench.addTask({ backlog: true });
    const change = (backlog: boolean) => bench.browser.ask('updateTask', { params: { id }, body: { backlog } });
    bench.pass(60_000);
    expect(await waitFor('the reason', () => bench.app.store.read.taskView(id)!.wait[0])).toMatchObject({ code: 'backlog' });
    expect(bench.task(id).state).toBe('ready');
    expect((await change(false)).json).not.toHaveProperty('backlog');
    await bench.inState(id, 'review');
    expect((await change(true)).status).toBe(409);
    expect(bench.events('message.created').filter(event => event.type === 'message.created' && event.payload.message.body.includes('out of the backlog'))).toHaveLength(1);
  });

  it('takes what is over off the board and puts it back, and nothing else', async () => {
    bench = await startTeam([quiet, done]);
    const [open, over, old] = [await bench.addTask({ backlog: true }), await bench.addTask({ backlog: true }), await bench.addTask({ backlog: true })];
    for (const id of [over, old]) await act(id, { action: 'cancel' });
    const clear = (body: { cleared: boolean; taskIds?: string[] }, id = bench.projectId) => bench.browser.ask('clearTasks', { params: { id }, body });
    const cleared = () => [open, over, old].map(id => bench.task(id).clearedAt !== null);

    expect((await clear({ cleared: true, taskIds: [over, open] })).status).toBe(409);
    expect((await clear({ cleared: true, taskIds: [over] })).json).toEqual({ count: 1 });
    expect(cleared()).toEqual([false, true, false]);
    expect((await clear({ cleared: true })).json).toEqual({ count: 1 });
    expect(cleared()).toEqual([false, true, true]);
    const other = await bench.addProject('other');
    expect((await clear({ cleared: false, taskIds: [over] }, other.projectId)).status).toBe(404);
    expect((await clear({ cleared: false, taskIds: [over] })).json).toEqual({ count: 1 });
    expect(cleared()).toEqual([false, false, true]);
  });
});

describe('holds and questions', () => {
  it('starts nothing while the owner tests, and goes on when the time is over', async () => {
    bench = await startTeam([quiet, done]);
    const hold = await bench.browser.call('createHold', { body: { kind: 'owner_testing', projectId: bench.projectId, minutes: 60 } });
    const id = await bench.addTask();
    bench.pass(60_000);
    expect(await waitFor('the reason', () => bench.app.store.read.taskView(id)!.wait[0])).toMatchObject({ code: 'held' });
    expect(bench.task(id).state).toBe('ready');
    bench.pass(60 * 60_000);
    await bench.inState(id, 'review');
    // Its timer runs on real time, so another hold makes it look at the clock.
    await bench.browser.call('createHold', { body: { kind: 'owner_paused', projectId: bench.projectId } });
    await waitFor('its end', () => bench.events('hold.released').find(event => event.type === 'hold.released' && event.payload.holdId === hold.id && event.payload.by === 'expiry'));
  });

  it("holds the tasks of a question until the owner's answer reaches the Manager", async () => {
    bench = await startTeam([
      manager({
        type: 'next',
        steps: ({ request }) => (request.prompt.includes('Ask me') ? [{ type: 'mcp', tool: 'ask_owner', input: { question: 'Which port?', options: ['80', '81'], taskIds: [bench.tasks()[0]!.id] }, required: true }] : [say('Good')]),
      }),
      done,
    ]);
    // Held first, so that it can't start before the question.
    const pause = await bench.browser.call('createHold', { body: { kind: 'owner_paused', projectId: bench.projectId } });
    const id = await bench.addTask();
    await bench.say('Ask me');
    const question = await waitFor('the question', () => bench.app.store.read.openQuestions({ projectId: bench.projectId })[0], 20_000);
    await bench.browser.call('releaseHold', { params: { id: pause.id } });
    bench.pass(60_000);
    await waitFor('the reason', () => bench.app.store.read.taskView(id)!.wait[0]);
    expect(bench.task(id).state).toBe('ready');

    const answered = await bench.browser.call('answerQuestion', { params: { id: question.id }, body: { answer: '81' } });
    expect(answered).toMatchObject({ answer: '81' });
    expect((await bench.browser.ask('answerQuestion', { params: { id: question.id }, body: { answer: '80' } })).status).toBe(409);
    await bench.inState(id, 'review');
    expect(bench.prompts(/Which port\?[^]*The owner wrote:\n> 81/)).toHaveLength(1);
  });

  it('takes only options of the question, and names all that were chosen', async () => {
    const options = [{ label: 'Red, dark', recommended: true }, { label: 'Blue', explanation: 'As in the logo' }, 'Green'];
    bench = await startTeam([
      manager({
        type: 'next',
        steps: ({ request }) =>
          request.prompt.includes('Ask me')
            ? [
                { type: 'mcp', tool: 'ask_owner', input: { question: 'Which colours?', context: 'The logo is new.', options, multiple: true, taskIds: [] }, required: true },
                { type: 'mcp', tool: 'ask_owner', input: { question: 'Which font?', options: ['Serif', 'Sans'], taskIds: [] }, required: true },
              ]
            : [say('Good')],
      }),
    ]);
    await bench.say('Ask me');
    const [colours, font] = await waitFor('both questions', () => {
      const open = bench.app.store.read.openQuestions({ projectId: bench.projectId });
      return open.length === 2 ? open : null;
    }, 20_000);
    expect(colours).toMatchObject({ context: 'The logo is new.', multiple: true, options: [options[0], options[1], { label: 'Green' }] });

    const send = async (id: string, body: object) => {
      const { status, json } = await bench.browser.ask('answerQuestion', { params: { id }, body });
      return json?.error?.code ?? status;
    };
    for (const body of [{}, { answer: '  ' }, { chosen: [] }, { chosen: ['Red'] }, { chosen: ['Red, dark', 'Pink'] }]) expect(await send(colours!.id, body), JSON.stringify(body)).toBe('invalid');
    expect(await send(font!.id, { chosen: ['Serif', 'Sans'] })).toBe('invalid');
    expect(bench.app.store.read.openQuestions({ projectId: bench.projectId })).toHaveLength(2);

    // Two devices at once: one counts, and the other one is told.
    const results = await Promise.all([send(font!.id, { chosen: ['Serif'] }), send(font!.id, { chosen: ['Sans'] })]);
    expect(results.toSorted()).toEqual([200, 'conflict']);
    expect(bench.app.store.read.question(font!.id)?.answer).toBe(results[0] === 200 ? 'Serif' : 'Sans');
    // Also with something that would be refused by itself.
    expect(await send(font!.id, { chosen: ['Nope'] })).toBe('conflict');

    expect(await send(colours!.id, { chosen: ['Blue', 'Red, dark'], answer: 'No pink' })).toBe(200);
    bench.pass(60_000);
    await bench.until('the answer', () => bench.prompts(/> Chosen:\n> - Red, dark\n> - Blue\n>\n> Added:\n> No pink/).length === 1);
    // What "B" means is told along.
    expect(bench.prompts(/> The logo is new\.\n> >\n> > Which colours\?\n> >\n> > A\. Red, dark\n> > B\. Blue\n> > C\. Green/)).toHaveLength(1);
  });

  it('sends several answers as one, so that the Manager reads all of them in a single turn', async () => {
    const ask = (question: string) => ({ type: 'mcp' as const, tool: 'ask_owner' as const, input: { question, options: ['A', 'B'], taskIds: [] }, required: true });
    bench = await startTeam([manager({ type: 'next', steps: ({ request }) => (request.prompt.includes('Ask me') ? [ask('First?'), ask('Second?'), ask('Third?')] : [say('Good')]) })]);
    const other = await bench.addProject('other');
    await bench.say('Ask me');
    const open = () => bench.app.store.read.openQuestions({ projectId: bench.projectId });
    const [first, second, third] = await waitFor('the questions', () => (open().length === 3 ? open().map(({ id }) => id) : null), 20_000);
    const send = (answers: { questionId: string; given: object }[], id = bench.projectId) => bench.browser.ask('answerQuestions', { params: { id }, body: { answers } });
    const given = (questionId: string, label: string) => ({ questionId, given: { chosen: [label] } });

    // One that can't be stored keeps back the others, or the owner would not know what was sent.
    expect((await send([given(first!, 'A'), given(second!, 'C')])).json?.error?.code).toBe('invalid');
    expect((await send([given(first!, 'A'), given(first!, 'B')])).json?.error?.code).toBe('invalid');
    expect((await send([given(first!, 'A')], other.projectId)).status).toBe(404);
    expect(open()).toHaveLength(3);

    await bench.until('the end of its turn', () => bench.app.store.read.runningTurns().length === 0);
    const before = bench.prompts(/./).length;
    await bench.browser.call('answerQuestion', { params: { id: third! }, body: { chosen: ['B'] } });
    // Answered on another device in the meantime: the rest still counts.
    expect((await send([given(first!, 'A'), { questionId: second!, given: { answer: 'Neither' } }, given(third!, 'A')])).json).toEqual({ answered: [first, second] });
    expect((await send([given(first!, 'B')])).json?.error?.code).toBe('conflict');
    expect(bench.app.store.read.question(third!)?.answer).toBe('B');
    bench.pass(60_000);
    await bench.until('the answers', () => bench.prompts(/First\?[^]*> A[^]*Second\?[^]*> Neither/).length === 1);
    expect(bench.prompts(/./).length - before).toBeLessThanOrEqual(2);
  });

  it('closes the question of a worker whose task is cancelled', async () => {
    bench = await startTeam([manager(...idle), worker({ type: 'mcp', tool: 'ask_lead', input: { question: 'Why?' }, required: true })]);
    const id = await bench.addTask();
    await waitFor('the question', () => bench.app.store.read.openQuestions({ projectId: bench.projectId })[0], 20_000);
    await bench.inState(id, 'ready');
    await act(id, { action: 'cancel' });
    expect(bench.app.store.read.openQuestions({ projectId: bench.projectId })).toEqual([]);
    expect(bench.app.store.read.activeHolds({ projectId: bench.projectId }, Date.now())).toEqual([]);
  });

  it('keeps the tasks of projects apart', async () => {
    bench = await startTeam([quiet, busy]);
    const other = await bench.addProject('other');
    const id = await bench.addTask();
    const wrong = await bench.browser.ask('sendMessage', { params: { id: other.projectId }, body: { idempotencyKey: 'wrong-project', to: `task:${id}`, body: 'Hello', mode: 'queue' } });
    expect(wrong.status).toBe(404);
    expect((await bench.browser.ask('createHold', { body: { kind: 'owner_paused', projectId: other.projectId, taskId: id } })).status).toBe(404);
  });
});
