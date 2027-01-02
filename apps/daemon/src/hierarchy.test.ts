import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, DECIDES_MS, type Id, type Role, type RoleInput } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { configOf, FILES } from './merging/testing/merge-bench.ts';
import { newKey } from './testing/bench.ts';
import { CLAUDE, idle, manager, say, startTeam, submit, worker, write, type TeamBench, type TeamOptions } from './testing/team-bench.ts';

// Who works for whom, and who may ask whom, in the whole app over HTTP with simulated agents.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});
const start = async (scripts: FakeScript[], options?: TeamOptions) => (bench = await startTeam(scripts, options));

const read = () => bench.app.store.read;
const roleOf = (name: string): Role => read().role(bench.projectId, name)!;
const save = (name: string, change: Partial<RoleInput>) => {
  const { projectId: _, name: _name, ...role } = roleOf(name);
  return bench.browser.call('saveRole', { params: { id: bench.projectId, name }, body: { ...role, ...change } });
};
const adviser = (...steps: FakeStep[]): FakeScript => ({ name: 'adviser', match: { role: 'adviser' }, steps });
const asks = (tool: 'ask_lead' | 'ask_role', input: object): FakeStep => ({ type: 'mcp', tool, input: { question: 'Which colour?', ...input }, required: true });
/** Asks in its first turn and finishes in the next one. */
const askingWorker = (ask: FakeStep) => {
  let asked = false;
  return worker({ type: 'next', steps: () => (asked ? [write('done.txt'), submit()] : ((asked = true), [ask])) });
};
const running = (what: string, find: () => { id: Id } | null) =>
  bench.until(what, () => {
    const session = find();
    return session && read().runningTurn(session.id) && bench.events('turn.text').some(event => event.sessionId === session.id) ? session.id : null;
  });
const lead = async () => {
  await bench.say('Go');
  return running('the Manager', () => read().openLeadSession(bench.projectId));
};
const question = () => bench.until('the question', () => read().openQuestions({ projectId: bench.projectId })[0]);
const holds = () => read().activeHolds({ projectId: bench.projectId }, Date.now());
const toLead = () => read().pendingMessages(bench.projectId, 'lead');
const reviewOf = (id: string) => bench.until('the review', () => bench.prompts(/Judge the change of task/).some(prompt => prompt.includes(id)));

describe('a task that the owner reviews', () => {
  it("is still the Manager's, which only can't decide about its result", async () => {
    await start([manager(...idle), worker({ type: 'next', steps: () => [write('a.txt'), submit()] })]);
    const choose = (leadReviews: boolean) => bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { leadReviews } });
    expect(await choose(false)).toMatchObject({ leadReviews: false });
    const id = await bench.addTask({ title: 'Mine' });
    const { headSha } = await bench.inState(id, 'review');
    expect(read().pendingApprovals({ taskId: id })[0]?.detail).toEqual({ kind: 'merge', headSha, recommendation: null });
    expect(toLead()).toEqual([]);

    const session = await lead();
    expect((await bench.call(session, 'get_board', {})).value.tasks).toMatchObject([{ id, reviewedBy: 'the owner' }]);
    const next = { title: 'T', brief: 'B', acceptance: 'A', role: 'backend', dependsOn: [id] };
    expect((await bench.call(session, 'create_task', next)).value).toMatchObject({ reviewedBy: 'the owner' });
    for (const [tool, input] of [
      ['request_changes', { taskId: id, feedback: 'Do what I say' }],
      ['approve_task', { taskId: id, headSha }],
      ['close_task', { taskId: id, note: 'Fine' }],
      ['accept_report', { taskId: id, reportId: 'x' }],
    ] as const) {
      expect(await bench.call(session, tool, input), tool).toMatchObject({ ok: false, value: expect.stringContaining('The owner reviews this task') });
    }
    expect(await bench.call(session, 'update_task', { taskId: id, priority: 1 })).toMatchObject({ ok: true });

    // In the middle of its turn, the owner hands the review over.
    await bench.browser.call('updateTask', { params: { id }, body: { leadReviews: true } });
    await reviewOf(id);
    expect(await bench.call(session, 'approve_task', { taskId: id, headSha, note: 'Good' })).toMatchObject({ ok: true });
  });
});

describe('a review that the owner takes over while the Manager reads', () => {
  it("doesn't wake the Manager again when that turn is cut short", async () => {
    await start([manager(...idle), worker({ type: 'next', steps: () => [write('a.txt'), submit()] })]);
    const id = await bench.addTask({ title: 'Mine' });
    await bench.inState(id, 'review');
    const session = await running('the review', () => read().openLeadSession(bench.projectId));
    expect(toLead()).toEqual([]);

    await bench.browser.call('updateTask', { params: { id }, body: { leadReviews: false } });
    await bench.browser.call('interruptSession', { params: { id: session } });
    await bench.until('the end of the turn', () => !read().runningTurn(session));
    await bench.browser.call('resumeLead', { params: { id: bench.projectId } });
    await bench.until('the old request to go', () => toLead().length === 0);
    expect(bench.prompts(/waits for your review/)).toHaveLength(1);
    expect(read().runningTurn(session)).toBeNull();
  });
});

describe('a role that reports to the owner', () => {
  it('gets no work, change, answer or review from the Manager, which knows it from the start', async () => {
    await start([manager(...idle), worker({ type: 'next', steps: () => [write('a.txt'), submit()] })]);
    await save('backend', { reportsTo: 'owner' });
    const id = await bench.addTask({ title: 'Mine' });
    const { headSha } = await bench.inState(id, 'review');
    const [approval] = read().pendingApprovals({ taskId: id });
    expect(approval?.detail).toEqual({ kind: 'merge', headSha, recommendation: null });
    // The Manager isn't even woken for it.
    expect(toLead()).toEqual([]);

    const session = await lead();
    const [request] = bench.fakes.claude.turns.map(turn => turn.request).filter(turn => turn.access === 'read');
    expect(request?.instructions).toMatch(/report to the owner and not to you: backend \(Backend\)/);
    const board = (await bench.call(session, 'get_board', {})).value;
    expect(board.roles.map((role: { name: string }) => role.name)).toEqual(['frontend']);
    expect(board.tasks).toMatchObject([{ id, reportsTo: 'owner' }]);
    expect(await bench.call(session, 'get_diff', { taskId: id })).toMatchObject({ ok: true });

    const task = { title: 'T', brief: 'B', acceptance: 'A' };
    for (const [tool, input] of [
      ['create_task', { ...task, role: 'backend' }],
      ['update_task', { taskId: id, cancel: true }],
      ['request_changes', { taskId: id, feedback: 'Do what I say' }],
      ['approve_task', { taskId: id, headSha }],
      ['ask_owner', { question: 'Q', taskIds: [id] }],
    ] as const) {
      expect(await bench.call(session, tool, input), tool).toMatchObject({ ok: false, value: expect.stringContaining('reports to the owner') });
    }
    expect(bench.task(id).state).toBe('review');
    // It can plan around such a task all the same.
    expect(await bench.call(session, 'create_task', { ...task, role: 'frontend', dependsOn: [id] })).toMatchObject({ ok: true });
  });

  it('asks the owner instead of the Manager', async () => {
    await start([manager(...idle), askingWorker(asks('ask_lead', {}))]);
    await save('backend', { reportsTo: 'owner' });
    const id = await bench.addTask();
    const asked = await question();
    expect(asked).toMatchObject({ audience: 'owner', askedRole: null, body: 'Which colour?' });
    expect(holds()).toMatchObject([{ taskId: id, kind: 'owner_question' }]);
    expect(toLead()).toEqual([]);
    expect(bench.prompts()).toHaveLength(1);

    await bench.inState(id, 'ready');
    await bench.browser.call('answerQuestion', { params: { id: asked.id }, body: { answer: 'Blue' } });
    await bench.inState(id, 'review');
    expect(bench.prompts(/The owner wrote:\n> Blue/)).toHaveLength(1);
  });

  it('is merged only by the owner after its checks, also where nobody else has to agree', async () => {
    await start([manager(say('Fine')), worker({ type: 'next', steps: () => [write('file.txt'), submit()] })]);
    await bench.git('config', 'core.autocrlf', 'false');
    await bench.commit({ ...FILES, [CONFIG_FILE]: configOf() });
    await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: 'auto' } });
    await save('backend', { reportsTo: 'owner' });
    const id = await bench.addTask();
    const approval = await bench.until('the request', () => read().pendingApprovals({ taskId: id })[0]);
    expect(bench.task(id).state).toBe('review');
    expect(read().gateRuns({ taskId: id }).map(({ status }) => status)).toContain('passed');
    await bench.browser.call('decideApproval', { params: { id: approval.id }, body: { decision: 'allow', headSha: bench.task(id).headSha! } });
    await bench.inState(id, 'merged');
    expect(existsSync(path.join(bench.repo, 'file.txt'))).toBe(true);
  });

  it('takes what is open along when it is switched to the owner, and tells the Manager in a new session', async () => {
    let turns = 0;
    await start([manager(say('Hello')), worker({ type: 'next', steps: () => (++turns === 1 ? [write('a.txt'), submit()] : [asks('ask_lead', {})]) })]);
    const done = await bench.addTask({ title: 'Done' });
    await bench.inState(done, 'review');
    const asking = await bench.addTask({ title: 'Asking' });
    const asked = await question();
    await bench.inState(asking, 'ready');
    await bench.until('the Manager to be done', () => read().runningTurns().length === 0 && toLead().length === 0);
    expect(asked.audience).toBe('lead');
    const session = read().openLeadSession(bench.projectId)!;

    await save('backend', { reportsTo: 'owner' });
    expect(read().question(asked.id)).toMatchObject({ audience: 'owner' });
    expect(holds()).toMatchObject([{ taskId: asking, kind: 'owner_question' }]);
    expect(read().pendingApprovals({ taskId: done })).toHaveLength(1);
    expect((await bench.browser.call('overview')).questions.map(({ id }) => id)).toEqual([asked.id]);
    expect(read().session(session.id)?.endedAt).not.toBeNull();
    // Saving it once more asks nothing twice.
    await save('backend', { title: 'Server' });
    expect(read().pendingApprovals({ taskId: done })).toHaveLength(1);
  });

  it('has its task closed by the owner when that changed nothing, which starts the work that waits for it', async () => {
    await start([manager(...idle), worker(submit())]);
    await save('backend', { reportsTo: 'owner' });
    const id = await bench.addTask({ title: 'Mine' });
    await bench.inState(id, 'review');
    expect(read().taskView(id)).toMatchObject({ headSha: null, reportsToOwner: true });
    expect(toLead()).toEqual([]);
    const session = await lead();
    expect(await bench.call(session, 'close_task', { taskId: id, note: 'Fine' })).toMatchObject({ ok: false, value: expect.stringContaining('reports to the owner') });
    await bench.call(session, 'create_task', { title: 'T', brief: 'B', acceptance: 'A', role: 'frontend', dependsOn: [id] });
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'close' } });
    expect(bench.task(id).state).toBe('closed');
    expect(toLead()).toContainEqual(expect.objectContaining({ taskId: id, wakes: false, body: expect.stringContaining('Tasks that waited for it start by themselves.') }));
  });

  it('hands its report to the owner, and to the Manager once it is switched back', async () => {
    const report: FakeStep = { type: 'mcp', tool: 'submit_result', input: { summary: 'Found it', report: 'The index is missing' }, required: true };
    await start([manager(...idle), worker(report)]);
    await save('backend', { access: 'read', reportsTo: 'owner' });
    const ids = [await bench.addTask({ kind: 'report' }), await bench.addTask({ kind: 'report' })] as const;
    for (const id of ids) await bench.inState(id, 'review');
    expect(toLead()).toEqual([]);

    const session = await lead();
    const reportId = read().taskDetail(ids[0])!.report!.id;
    expect(await bench.call(session, 'accept_report', { taskId: ids[0], reportId })).toMatchObject({ ok: false, value: expect.stringContaining('reports to the owner') });
    await bench.browser.call('taskAction', { params: { id: ids[0] }, body: { action: 'accept_report', reportId } });
    expect(bench.task(ids[0]).state).toBe('accepted');

    await save('backend', { access: 'read', reportsTo: 'lead' });
    expect(toLead().map(({ taskId, body }) => [taskId, body])).toContainEqual([ids[1], expect.stringContaining('handed in its report')]);
  });

  it('gives what is in review to the Manager when it is switched back', async () => {
    let turns = 0;
    await start([manager(...idle), worker({ type: 'next', steps: () => (++turns === 1 ? [write('a.txt'), submit()] : [submit()]) })]);
    await save('backend', { reportsTo: 'owner' });
    const changed = await bench.addTask({ title: 'Changed' });
    await bench.inState(changed, 'review');
    const unchanged = await bench.addTask({ title: 'Unchanged' });
    await bench.inState(unchanged, 'review');
    await lead();

    await save('backend', { reportsTo: 'lead' });
    expect(read().pendingApprovals({ projectId: bench.projectId })).toEqual([]);
    // A reviewer reads the change. The Manager has nothing to read, and closes what changed nothing.
    expect(toLead().map(({ taskId, badge }) => [taskId, badge])).toEqual([[unchanged, 'needs_review']]);
    await reviewOf(changed);
    expect(read().taskView(unchanged)?.reportsToOwner).toBe(false);
  });

  it("tells the owner when the Manager cancels what the owner's task waits for", async () => {
    await start([manager(...idle), worker(...idle)]);
    await save('backend', { reportsTo: 'owner' });
    const base = await bench.addTask({ title: 'Base', role: 'frontend' });
    const session = await lead();
    const next = await bench.addTask({ title: 'Next', dependsOn: [base] });
    const later = await bench.addTask({ title: 'Later', role: 'frontend', dependsOn: [base] });
    const { ok, value } = await bench.call(session, 'update_task', { taskId: base, cancel: true });
    expect(ok).toBe(true);
    // It can only do something about its own.
    expect(value.note).toContain(later);
    expect(value.note).not.toContain(next);
    expect(read().messageByKey(`cancelled:${base}:${next}`)).toMatchObject({ taskId: next, recipient: 'owner', body: expect.stringContaining('> Base') });
    expect(read().messageByKey(`cancelled:${base}:${later}`)).toBeNull();
    await bench.until('the reason', () => read().taskView(next)?.wait.some(({ code }) => code === 'dependency_cancelled'));
  });

  it("gets the owner's answer to what the Manager had asked about its task before", async () => {
    await start([manager(...idle), worker(...idle)]);
    const first = await bench.addTask({ title: 'First' });
    const held = await bench.addTask({ title: 'Held', dependsOn: [first] });
    const session = await lead();
    await bench.call(session, 'ask_owner', { question: 'Which database?', taskIds: [held] });
    await save('backend', { reportsTo: 'owner' });
    await bench.browser.call('answerQuestion', { params: { id: (await question()).id }, body: { answer: 'Postgres' } });
    const letters = read().pendingMessages(bench.projectId, `task:${held}`);
    expect(letters.map(({ sender, wakes }) => [sender, wakes])).toEqual([['system', false], ['owner', true]]);
    expect(letters[0]!.body).toContain('> Which database?');
    expect(letters[1]!.body).toBe('Postgres');
    expect(toLead().map(({ body }) => body)).toContain('Postgres');
  });

  it('passes everything on when its project comes back with a new team', async () => {
    const report: FakeStep = { type: 'mcp', tool: 'submit_result', input: { summary: 'Found it', report: 'The index is missing' }, required: true };
    await start([manager(...idle), adviser(say('Hello')), worker(report)]);
    await save('backend', { access: 'read', reportsTo: 'owner', contacts: ['frontend'] });
    await bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: 'role:frontend', body: 'Hi', mode: 'queue' } });
    const chat = await bench.until('the answer', () => {
      const session = read().openRoleSession(bench.projectId, 'frontend');
      return session && read().lastTurn(session.id)?.state === 'ok' ? session.id : null;
    });
    const id = await bench.addTask({ kind: 'report' });
    await bench.inState(id, 'review');
    expect(toLead()).toEqual([]);

    await bench.browser.call('removeProject', { params: { id: bench.projectId } });
    const team = [
      { name: 'lead', title: 'Manager', access: 'read' as const, instructions: '' },
      { name: 'backend', title: 'Backend', access: 'write' as const, instructions: '' },
    ];
    await bench.browser.call('addProject', { body: { rootPath: bench.repo, team } });
    expect(roleOf('backend')).toMatchObject({ reportsTo: 'lead', contacts: [] });
    const sent = bench.events().flatMap(event => (event.type === 'message.created' ? [event.payload.message] : []));
    expect(sent.map(({ recipient, taskId, body }) => [recipient, taskId, body])).toContainEqual(['lead', id, expect.stringContaining('handed in its report')]);
    // A later role of that name must not go on from it.
    expect(read().session(chat)).toMatchObject({ endedAt: expect.any(Number), handoff: null });
  });

  it('leaves everything else as it was when it is saved without these fields', async () => {
    await start([]);
    await save('backend', { reportsTo: 'owner', contacts: ['frontend'] });
    const { title, access, instructions, bindings } = roleOf('backend');
    await bench.browser.call('saveRole', { params: { id: bench.projectId, name: 'backend' }, body: { title, access, instructions, bindings } });
    expect(roleOf('backend')).toMatchObject({ reportsTo: 'owner', contacts: ['frontend'] });
    expect(roleOf('frontend')).toMatchObject({ reportsTo: 'lead', contacts: [] });
  });
});

describe('asking another role', () => {
  it('takes the question of a worker to a role it may ask, and the answer back', async () => {
    await start([manager(...idle), adviser(say('Blue, as in the logo')), askingWorker(asks('ask_role', { role: 'frontend' }))]);
    await save('backend', { contacts: ['frontend'] });
    const id = await bench.addTask();
    await bench.inState(id, 'review');
    const [first] = bench.fakes.codex.turns.map(turn => turn.request);
    expect(first?.instructions).toContain('With ask_role you can ask: frontend (Frontend). Nobody else.');
    expect(bench.prompts(/> Which colour\?/).length).toBeGreaterThan(0);
    expect(bench.prompts(/> Blue, as in the logo/)).toHaveLength(1);

    const { questions } = await bench.browser.call('getTask', { params: { id } });
    expect(questions).toMatchObject([{ askedRole: 'frontend', answer: 'Blue, as in the logo' }]);
    expect(holds()).toEqual([]);
    const chat = read().openRoleSession(bench.projectId, 'frontend')!;
    expect(chat).toMatchObject({ taskId: null, accountId: CLAUDE, title: 'Which colour?' });
    // The answer is for the worker. Nothing of it asks for the owner's attention.
    const { items } = await bench.browser.call('timeline', { params: { id: chat.id } });
    expect(items.flatMap(item => (item.kind === 'message' ? [[item.message.sender, item.message.recipient]] : []))).toEqual([[`task:${id}`, 'role:frontend'], ['role:frontend', `task:${id}`]]);
    expect(read().roleChat(bench.projectId, 'frontend')).toMatchObject({ pausedReason: null, turnsInARow: 0 });
  });

  it('is refused for every role that is not on the list, and between roles without a task', async () => {
    await start([manager(...idle), worker(...idle), adviser(...idle)]);
    await bench.addTask();
    const from = await running('the worker', () => read().openTaskSession(bench.tasks()[0]!.id));
    const ask = (session: Id, role: string) => bench.call(session, 'ask_role', { role, question: 'Q' });
    expect(await ask(from, 'frontend')).toMatchObject({ ok: false });
    await save('backend', { contacts: ['frontend'] });
    for (const role of ['lead', 'backend', 'nobody']) expect(await ask(from, role), role).toMatchObject({ ok: false });
    const session = await lead();
    expect(await ask(session, 'frontend')).toMatchObject({ ok: false });
    expect(read().openQuestions({ projectId: bench.projectId })).toEqual([]);

    await save('frontend', { contacts: ['backend'] });
    expect(await ask(from, 'frontend')).toMatchObject({ ok: true });
    const asked = await running('the asked role', () => read().openRoleSession(bench.projectId, 'frontend'));
    expect(await ask(asked, 'backend')).toMatchObject({ ok: false });
    // It isn't the Manager's question either.
    const [open] = read().openQuestions({ projectId: bench.projectId });
    expect(await bench.call(session, 'answer_worker', { questionId: open!.id, answer: 'A' })).toMatchObject({ ok: false });
  });

  it('ends after a while when the asked role is stopped, but not while it works on its answer', async () => {
    await start([manager(...idle), adviser(...idle), askingWorker(asks('ask_role', { role: 'frontend' }))]);
    await save('backend', { contacts: ['frontend'] });
    const id = await bench.addTask();
    const asked = await question();
    const session = await running('the asked role', () => read().openRoleSession(bench.projectId, 'frontend'));
    bench.pass(DECIDES_MS + 1);
    expect(read().question(asked.id)?.answer).toBeNull();
    await bench.browser.call('interruptSession', { params: { id: session } });
    await bench.until('its end', () => read().question(asked.id)?.answeredAt);
    expect(read().question(asked.id)?.answer).toMatch(/did not answer in time/);
    await bench.inState(id, 'review');
  });

  it('is refused for a role without an account, and ends when the asked one loses its last', async () => {
    await start([manager(...idle), worker(...idle), adviser(...idle)]);
    await save('backend', { contacts: ['frontend'] });
    const { bindings } = roleOf('frontend');
    await save('frontend', { bindings: [] });
    const id = await bench.addTask();
    const from = await running('the worker', () => read().openTaskSession(id));
    const ask = () => bench.call(from, 'ask_role', { role: 'frontend', question: 'Q' });
    expect(await ask()).toMatchObject({ ok: false, value: expect.stringContaining('no account') });
    await save('frontend', { bindings });
    expect(await ask()).toMatchObject({ ok: true });
    const asked = await question();
    await save('frontend', { bindings: [] });
    expect(read().question(asked.id)?.answer).toMatch(/has no account any more/);
    expect(holds()).toEqual([]);
  });

  it("doesn't run the Manager into its limit of turns while it reads the answers", async () => {
    let asked = 0;
    const next = { type: 'next', steps: () => (asked === 5 ? [say('Done')] : [asks('ask_role', { role: 'frontend', question: `Question ${++asked}?` })]) } satisfies FakeStep;
    await start([manager(next), adviser(say('Blue'))]);
    await save('lead', { contacts: ['frontend'] });
    await bench.say('Go');
    await bench.until('the last answer to be read', () => asked === 5 && read().openQuestions({ projectId: bench.projectId }).length === 0 && toLead().length === 0 && read().runningTurns().length === 0);
    expect(read().project(bench.projectId)?.leadPausedReason).toBeNull();
    expect(read().roleAnswersInARow(bench.projectId)).toBe(5);
  });

  it('brings no question back that somebody else has answered meanwhile', async () => {
    await start([adviser(...idle), worker(...idle)]);
    await save('backend', { contacts: ['frontend'] });
    const id = await bench.addTask();
    const from = await running('the worker', () => read().openTaskSession(id));
    await bench.call(from, 'ask_role', { role: 'frontend', question: 'Q' });
    const asked = await question();
    const chat = await running('the asked role', () => read().openRoleSession(bench.projectId, 'frontend'));
    await bench.browser.call('answerQuestion', { params: { id: asked.id }, body: { answer: 'Mine' } });
    await bench.browser.call('interruptSession', { params: { id: chat } });
    await bench.until('the turn to end', () => read().runningTurn(chat) === null);
    const last = read().lastTurn(chat);
    await bench.browser.call('resumeRole', { params: { id: bench.projectId, name: 'frontend' } });
    await bench.until('the question to be gone', () => read().messageByKey(`asked:${asked.id}`) === null);
    expect(read().lastTurn(chat)?.id).toBe(last?.id);
  });

  it('keeps no role on the list that was deleted meanwhile', async () => {
    await start([]);
    const tester: RoleInput = { title: 'Tester', access: 'write', instructions: '', bindings: [] };
    await bench.browser.call('saveRole', { params: { id: bench.projectId, name: 'tester' }, body: tester });
    await save('backend', { contacts: ['frontend', 'tester'] });
    await bench.browser.call('deleteRole', { params: { id: bench.projectId, name: 'tester' } });
    await save('backend', { contacts: ['frontend', 'tester', 'backend'] });
    expect(roleOf('backend').contacts).toEqual(['frontend']);
  });

  it('answers one question in each turn, so that every answer belongs to one', async () => {
    let answers = 0;
    await start([adviser({ type: 'next', steps: () => [say(`Answer ${++answers}`)] }), worker(...idle)]);
    await save('backend', { contacts: ['frontend'] });
    const id = await bench.addTask();
    const from = await running('the worker', () => read().openTaskSession(id));
    const bodies = ['One?', 'Two?', 'Three?', 'Four?', 'Five?'];
    for (const body of bodies) expect(await bench.call(from, 'ask_role', { role: 'frontend', question: body })).toMatchObject({ ok: true });
    // More than the limit of turns in a row, which is not for this.
    await bench.until('all answers', () => read().openQuestions({ projectId: bench.projectId }).length === 0);
    for (const body of bodies) expect(bench.prompts(new RegExp(`> ${body.replace('?', '\\?')}`)), body).toHaveLength(1);
    const { questions } = await bench.browser.call('getTask', { params: { id } });
    expect(new Map(questions.map(question => [question.body, question.answer]))).toEqual(new Map(bodies.map((body, i) => [body, `Answer ${i + 1}`])));
  });

  it('gives an answer of its own when the owner takes the role away', async () => {
    await start([adviser(...idle), askingWorker(asks('ask_role', { role: 'frontend' }))]);
    await save('backend', { contacts: ['frontend'] });
    // Paused, so that the question is still unread.
    await bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: 'role:frontend', body: 'Wait', mode: 'queue' } });
    const chat = await running('the role', () => read().openRoleSession(bench.projectId, 'frontend'));
    await bench.browser.call('interruptSession', { params: { id: chat } });
    const id = await bench.addTask();
    const asked = await question();
    expect(holds()).toMatchObject([{ taskId: id, kind: 'lead_question', reason: 'Waits for the answer of Frontend' }]);
    await bench.inState(id, 'ready');

    await save('backend', { contacts: [] });
    expect(read().question(asked.id)?.answer).toMatch(/no longer lets you ask/);
    expect(read().messageByKey(`asked:${asked.id}`)).toBeNull();
    await bench.inState(id, 'review');
  });
});
