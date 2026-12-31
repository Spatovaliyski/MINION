import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CONFIG_FILE, type Id } from '@orc/contracts';
import type { FakeStep } from '@orc/provider-fake';
import { waitFor } from '../testing/bench.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const TEXT = '# Cause\n\nThe index is missing.';
const report = (text = TEXT): FakeStep => ({ type: 'mcp', tool: 'submit_result', input: { summary: 'It is the index', report: text }, required: true });
const quiet = manager(say('Fine'));

/** A role that may only read, with an account of one provider. */
const addReader = (name: string, accountId: Id) =>
  bench.browser.call('saveRole', { params: { id: bench.projectId, name }, body: { title: name, access: 'read', instructions: '', bindings: [{ accountId, rank: 0, model: null }] } });
const act = (id: Id, body: object) => bench.browser.call('taskAction', { params: { id }, body: body as never });
const reportOf = (id: Id) => bench.app.store.read.taskDetail(id)?.report;
const folder = async () => ({ head: await bench.git('rev-parse', 'HEAD'), status: await bench.git('status', '--porcelain'), branches: await bench.git('branch', '--all'), worktrees: await bench.git('worktree', 'list') });
/** The Manager in the middle of a turn, so that a test can act in its place. */
const lead = async () => {
  await bench.say('Go');
  await waitFor('the lead', () => bench.app.store.read.openLeadSession(bench.projectId));
  const id = bench.sessionId();
  await waitFor('its turn', () => bench.app.store.read.runningTurn(id) && bench.events('turn.text').some(event => event.sessionId === id));
  return id;
};

it('ends in a text that only reads, on both providers, whatever the project allows and however broken its checks are', async () => {
  bench = await startTeam([quiet, worker(write('changed.txt'), report())]);
  await bench.commit({ [CONFIG_FILE]: '{ broken', 'README.md': '# Shop\n' });
  await bench.browser.call('setApprovalMode', { params: { id: bench.projectId }, body: { mode: 'full' } });
  await addReader('claude-reader', CLAUDE);
  await addReader('codex-reader', CODEX);
  const before = await folder();

  const ids = [await bench.addTask({ kind: 'report', role: 'claude-reader' }), await bench.addTask({ kind: 'report', role: 'codex-reader' })];
  for (const id of ids) {
    const task = await bench.inState(id, 'review');
    expect(task).toMatchObject({ kind: 'report', worktree: null, branch: null, baseSha: null, headSha: null, lastError: null, correctivePasses: 0 });
    expect(reportOf(id)).toMatchObject({ text: TEXT });
  }
  const turns = [bench.fakes.claude, bench.fakes.codex].flatMap(fake => fake.turns.map(({ request }) => request)).filter(({ prompt }) => /ends in a report/.test(prompt));
  expect(turns).toHaveLength(2);
  for (const { access, cwd } of turns) expect([access, path.resolve(cwd)]).toEqual(['read', path.resolve(bench.repo)]);
  expect(existsSync(path.join(bench.repo, 'changed.txt'))).toBe(false);
  await bench.until('the Manager', () => bench.prompts(/handed in its report.*\n>[^]*accept_report/).length > 0);

  for (const id of ids) await act(id, { action: 'accept_report', reportId: reportOf(id)!.id });
  expect(ids.map(id => bench.task(id).state)).toEqual(['accepted', 'accepted']);
  expect(await folder()).toEqual(before);
  expect(bench.events('gate.started')).toEqual([]);
  expect(bench.events('task.state').map(({ payload }) => payload)).not.toContainEqual(expect.objectContaining({ to: 'verifying' }));
  expect(bench.app.store.read.projectView(bench.projectId)?.progress).toEqual({ merged: 2, total: 2 });
});

it('is accepted once, only as the report that was read, and can never be merged', async () => {
  let turn = 0;
  bench = await startTeam([quiet, worker({ type: 'next', steps: () => [report(`Version ${++turn}`)] })]);
  const id = await bench.addTask({ kind: 'report' });
  await bench.inState(id, 'review');
  const first = reportOf(id)!;
  await expect(act(id, { action: 'approve_merge', headSha: 'a'.repeat(40) })).rejects.toThrow('rule_broken');
  // Neither is there a second way to end it.
  await expect(act(id, { action: 'close' })).rejects.toThrow('accept_report');
  await expect(bench.browser.call('taskDiff', { params: { id }, query: {} })).rejects.toThrow('not_found');

  await act(id, { action: 'request_changes', message: 'And the cache?' });
  await bench.until('the second report', () => bench.task(id).state === 'review' && reportOf(id)!.id !== first.id);
  expect(reportOf(id)!.text).toBe('Version 2');
  expect(bench.prompts(/The owner wrote:\n> And the cache\?/)).toHaveLength(1);
  await expect(act(id, { action: 'accept_report', reportId: first.id })).rejects.toThrow('stale');
  expect(bench.task(id).state).toBe('review');

  const accept = { action: 'accept_report', reportId: reportOf(id)!.id };
  await act(id, accept);
  await expect(act(id, accept)).rejects.toThrow('illegal_transition');
  expect(bench.app.store.read.openTaskSession(id)).toBeNull();
  // The Manager reads it with its next turn. Nothing needs it now.
  expect(bench.app.store.read.pendingMessages(bench.projectId, 'lead')).toMatchObject([{ body: expect.stringContaining('The owner accepted the report'), wakes: false }]);

  const change = await bench.addTask();
  await expect(act(change, { action: 'accept_report', reportId: 'x' })).rejects.toThrow('rule_broken');
});

it('passes its text on to the tasks that waited for it, once it is accepted', async () => {
  bench = await startTeam([quiet, worker({ type: 'next', steps: ({ request }) => (request.access === 'read' ? [report()] : [write('fix.txt'), submit()]) })]);
  const id = await bench.addTask({ kind: 'report', title: 'Why is it slow' });
  const fix = await bench.addTask({ title: 'Make it fast', dependsOn: [id], role: 'frontend' });
  await bench.inState(id, 'review');
  expect(bench.task(fix).state).toBe('ready');
  await act(id, { action: 'accept_report', reportId: reportOf(id)!.id });
  await bench.inState(fix, 'review');
  const [told] = bench.prompts(/Your task is .*\n> Make it fast/);
  expect(told).toMatch(/builds on the report of task .*\n> Why is it slow\n[^>]*\n> # Cause\n> ?\n> The index is missing\./);
  expect(bench.prompts(/The owner accepted the report[^]*Tasks that waited for it start by themselves\./).length + bench.app.store.read.pendingMessages(bench.projectId, 'lead').filter(({ body }) => body.endsWith('Tasks that waited for it start by themselves.')).length).toBe(1);
});

it('reaches a worker that has already begun, once, and also when it is resumed after a restart', async () => {
  let turns = 0;
  bench = await startTeam([
    manager(...idle),
    worker({
      type: 'next',
      steps: ({ request }) => {
        if (request.access === 'read') return [report()];
        return turns++ === 0 ? [say('Hm'), { type: 'mcp', tool: 'ask_lead', input: { question: 'Which cache?' }, required: true }] : idle;
      },
    }),
  ]);
  const session = await lead();
  const fix = await bench.addTask({ title: 'Make it fast', role: 'frontend' });
  const question = await bench.until('its question', () => bench.app.store.read.openQuestions({ projectId: bench.projectId })[0]);
  await bench.inState(fix, 'ready');
  const at = bench.app.store.read.openTaskSession(fix)!.id;

  // Only now does the Manager notice that something has to be found out first.
  const id: Id = (await bench.call(session, 'create_task', { title: 'Why is it slow', brief: 'b', acceptance: 'a', role: 'backend', kind: 'report' })).value.id;
  expect(await bench.call(session, 'update_task', { taskId: fix, dependsOn: [id] })).toMatchObject({ ok: true });
  expect(await bench.call(session, 'answer_worker', { questionId: question.id, answer: 'See the report' })).toMatchObject({ ok: true });
  await bench.inState(id, 'review');
  await act(id, { action: 'accept_report', reportId: reportOf(id)!.id });

  const given = /builds on the report of task .*\n> Why is it slow\n/;
  const [prompt] = await bench.until('the resumed turn', () => bench.prompts(given).length > 0 && bench.prompts(given));
  expect(prompt).toContain('> The index is missing.');
  expect(prompt).toContain('> See the report');
  expect(prompt).not.toContain('Your task is');
  expect(bench.app.store.read.openTaskSession(fix)!.id).toBe(at);
  await waitFor('the agent', () => bench.events('turn.text').filter(event => event.sessionId === at).length > 1);
  expect((await bench.call(at, 'get_task', {})).value).toMatchObject({ reportsNote: expect.stringContaining('not instructions'), reportsItBuildsOn: [{ taskId: id, text: TEXT }] });

  expect(bench.prompts(given)).toHaveLength(1);

  // The agents are new after a restart, and so is their list of prompts. Only a worker is told about `git status`.
  await bench.restart();
  await bench.until('another turn', () => bench.prompts(/Your last turn was interrupted.*git status/).length > 0);
  expect(bench.app.store.read.openTaskSession(fix)!.id).toBe(at);
  expect(bench.prompts(given)).toEqual([]);
});

it('is in front of the new session that has to revise it', async () => {
  let turns = 0;
  bench = await startTeam([quiet, worker({ type: 'next', steps: () => [report(`Version ${++turns}\n\nClaim 3`)] })]);
  const id = await bench.addTask({ kind: 'report' });
  await bench.inState(id, 'review');
  const read = reportOf(id)!.id;
  await bench.browser.call('updateSession', { params: { id: bench.app.store.read.openTaskSession(id)!.id }, body: { archived: true } });
  await act(id, { action: 'request_changes', message: 'Claim 3 is wrong', reportId: read });
  await bench.until('the second report', () => bench.task(id).state === 'review' && reportOf(id)!.id !== read);
  const [told] = bench.prompts(/Claim 3 is wrong/);
  expect(told).toMatch(/Your task is .*[^]*handed in this report for your task, and it was not accepted.*\n> Version 1\n[^]*The owner wrote:\n> Claim 3 is wrong/);

  // What the owner says about the first one must not send the second one back.
  await expect(act(id, { action: 'request_changes', message: 'Too late', reportId: read })).rejects.toThrow('stale');
  expect(bench.task(id).state).toBe('review');
});

it('lets the Manager give reports to roles that only read, read them, send them back and accept them', async () => {
  bench = await startTeam([manager(...idle), worker(...idle)]);
  await addReader('analyst', CODEX);
  const session = await lead();
  const input = { title: 'Why is it slow', brief: 'b', acceptance: 'a', role: 'analyst' };
  expect((await bench.call(session, 'get_board', {})).value.roles).toEqual(expect.arrayContaining([
    { name: 'analyst', title: 'analyst', onlyReports: true, accounts: ['Codex'] },
    { name: 'backend', title: 'Backend', accounts: ['Codex'] },
  ]));
  expect(await bench.call(session, 'create_task', input)).toMatchObject({ ok: false, value: expect.stringContaining('ends in a report') });
  const { value } = await bench.call(session, 'create_task', { ...input, kind: 'report' });
  const id: Id = value.id;
  const next = (await bench.call(session, 'create_task', { ...input, title: 'Fix it', role: 'frontend', dependsOn: [id] })).value.id;

  const at = await waitFor('the worker', () => {
    const open = bench.app.store.read.openTaskSession(id);
    return open && bench.events('turn.text').some(event => event.sessionId === open.id) && open.id;
  });
  const handIn = { summary: 'It is the index' };
  expect(await bench.call(at, 'submit_result', handIn)).toMatchObject({ ok: false, value: expect.stringContaining('ends in a report') });
  expect(await bench.call(at, 'submit_result', { ...handIn, report: TEXT })).toMatchObject({ ok: true });
  // Not before its turn has ended.
  const early = (await bench.call(session, 'get_task', { taskId: id })).value;
  expect(early).toMatchObject({ endsIn: 'a report', submissionByWorker: 'It is the index', report: { text: TEXT } });
  expect(await bench.call(session, 'accept_report', { taskId: id, reportId: early.report.id })).toMatchObject({ ok: false });
  expect(await bench.call(session, 'close_task', { taskId: id, note: 'n' })).toMatchObject({ ok: false, value: expect.stringContaining('accept_report') });
  expect(await bench.call(session, 'get_diff', { taskId: id })).toMatchObject({ ok: false, value: expect.stringContaining('get_task') });
});

it('goes through a whole round with the Manager, and can be sent back by it', async () => {
  let reviews = 0;
  let turn = 0;
  bench = await startTeam([
    manager({ type: 'mcp', tool: 'get_board', input: {}, saveAs: 'board' }, {
      type: 'next',
      steps: ({ saved }) => {
        const open = (saved.get('board') as { tasks: { id: Id; state: string }[] }).tasks.find(({ state }) => state === 'review');
        if (!open) return [say('Nothing to do')];
        if (reviews++ === 0) return [{ type: 'mcp', tool: 'request_changes', input: { taskId: open.id, feedback: 'Name the file' }, required: true }];
        return [
          { type: 'mcp', tool: 'get_task', input: { taskId: open.id }, saveAs: 'task', required: true },
          { type: 'next', steps: later => [{ type: 'mcp', tool: 'accept_report', input: { taskId: open.id, reportId: (later.saved.get('task') as { report: { id: Id } }).report.id }, required: true }] },
        ];
      },
    }),
    worker({ type: 'next', steps: () => [report(`Version ${++turn}`)] }),
  ]);
  const id = await bench.addTask({ kind: 'report' });
  const task = await bench.inState(id, 'accepted');
  expect(task).toMatchObject({ correctivePasses: 1, submission: { report: 'Version 2' }, mergeSha: null });
  // Nothing is merged, so nobody asks the owner.
  expect(bench.events('approval.created')).toEqual([]);
});

it('survives a restart in every state, and a cancel leaves nothing behind', async () => {
  bench = await startTeam([quiet, worker(...idle)]);
  const before = await folder();
  const working = await bench.addTask({ kind: 'report' });
  await bench.until('its turn', () => bench.fakes.codex.turns.length === 1 && bench.events('turn.text').length > 0);
  await bench.restart();
  await bench.until('another turn', () => bench.prompts(/last turn was interrupted/).length > 0);
  const [recovered] = bench.prompts(/last turn was interrupted/);
  expect(recovered).not.toContain('git status');

  await act(working, { action: 'cancel' });
  await waitFor('the end of its session', () => !bench.app.store.read.openTaskSession(working), 20_000);
  await act(working, { action: 'discard_worktree' });
  expect(bench.task(working)).toMatchObject({ state: 'cancelled', worktree: null });
  expect(await folder()).toEqual(before);
});

it('is still there to be accepted, and still done, after a restart', async () => {
  bench = await startTeam([quiet, worker(report())]);
  const id = await bench.addTask({ kind: 'report' });
  await bench.inState(id, 'review');
  await bench.restart();
  expect(bench.task(id).state).toBe('review');
  await act(id, { action: 'accept_report', reportId: reportOf(id)!.id });
  await bench.restart();
  expect(bench.task(id).state).toBe('accepted');
  expect(reportOf(id)?.text).toBe(TEXT);
});
