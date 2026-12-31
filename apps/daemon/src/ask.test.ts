import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { demoScripts, type FakeScript, type FakeStep } from '@orc/provider-fake';
import { newKey } from './testing/bench.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, worker, type TeamBench, type TeamOptions } from './testing/team-bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});
const start = async (scripts: FakeScript[], options?: TeamOptions) => (bench = await startTeam(scripts, options));

const adviser = (...steps: FakeStep[]): FakeScript => ({ name: 'adviser', match: { role: 'adviser' }, steps });
const params = () => ({ params: { id: bench.projectId, name: 'backend' } });
const ask = (body: string, mode: 'queue' | 'interrupt' = 'queue', to = 'role:backend') =>
  bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: to as 'lead', body, mode } });
const chat = () => bench.app.store.read.openRoleSession(bench.projectId, 'backend');
const stateOf = () => bench.app.store.read.roleChat(bench.projectId, 'backend');
const turnsOf = (sessionId: Id) => bench.events('turn.started').filter(event => event.sessionId === sessionId).length;
const running = (find: () => { id: Id } | null) => bench.until('a running turn', () => (find() && bench.app.store.read.runningTurn(find()!.id) ? find()! : null));
const endedTurns = (count: number) => bench.until(`${count} ended turns`, () => bench.events('turn.ended').length >= count);
const requests = () => [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].map(turn => turn.request);
const messages = async (sessionId: Id) =>
  (await bench.browser.call('timeline', { params: { id: sessionId } })).items.flatMap(item => (item.kind === 'message' ? [[item.message.sender, item.message.body]] : []));

describe('asking a role', () => {
  it('answers from the project itself, only reading, and leaves the Manager alone', async () => {
    await start([adviser(say('It is a test project'))]);
    // Everything that lets the workers of this role write.
    await bench.browser.call('setApprovalMode', { params: { id: bench.projectId }, body: { mode: 'full' } });
    const sent = await ask('What is this?');
    expect(sent).toMatchObject({ sender: 'owner', recipient: 'role:backend', taskId: null });
    await endedTurns(1);

    const session = chat()!;
    expect(session).toMatchObject({ taskId: null, role: 'backend', accountId: CODEX, title: 'What is this?' });
    expect(await messages(session.id)).toEqual([['owner', 'What is this?'], ['role:backend', 'It is a test project']]);
    const [request] = requests();
    expect(request).toMatchObject({ access: 'read', cwd: expect.stringMatching(/repo$/), instructions: expect.stringContaining('Rules of backend') });
    expect(request?.instructions).toContain('Your role is "Backend"');
    expect(await readdir(path.join(bench.dir, 'data')).then(names => names.includes('worktrees'))).toBe(false);

    const snapshot = await bench.browser.call('snapshot', { params: { id: bench.projectId } });
    expect(snapshot).toMatchObject({ leadSessionId: null, tasks: [], project: { roleChats: [], leadPausedReason: null } });
    expect(bench.app.store.read.leadTurnsInARow(bench.projectId)).toBe(0);
  });

  it('has only tools that read, also when it asks for another one', async () => {
    await start([adviser(...idle)]);
    const task = await bench.addTask({ role: 'frontend', dependsOn: [] });
    await ask('Look around');
    const { id } = await running(chat);
    const board = await bench.call(id, 'get_board', {});
    expect(board).toMatchObject({ ok: true, value: { tasks: [{ id: task }] } });
    // Nothing on it suggests that it could give out work.
    expect(board.value).not.toHaveProperty('roles');
    expect(await bench.call(id, 'get_task', { taskId: task })).toMatchObject({ ok: true, value: { brief: 'Do something' } });

    const newTask = { title: 'T', brief: 'B', acceptance: 'A', role: 'backend' };
    for (const [tool, input] of [
      ['create_task', newTask], ['update_task', { taskId: task, cancel: true }], ['approve_task', { taskId: task, headSha: 'a'.repeat(40) }],
      ['request_changes', { taskId: task, feedback: 'No' }], ['ask_owner', { question: 'Q', taskIds: [] }], ['submit_result', { summary: 'S' }], ['ask_lead', { question: 'Q' }],
    ] as const) {
      expect(await bench.call(id, tool, input), tool).toMatchObject({ ok: false });
    }
    expect(bench.tasks()).toHaveLength(1);
  });

  it('runs beside the Manager and a worker of the same role, each in its own conversation', async () => {
    await start([adviser(...idle), manager(...idle), worker(...idle)]);
    const task = await bench.addTask();
    const theWorker = await running(() => bench.app.store.read.openTaskSession(task));
    await bench.say('Plan something');
    const lead = await running(() => bench.app.store.read.openLeadSession(bench.projectId));
    await ask('And what do you think?');
    const role = await running(chat);
    expect(new Set([theWorker.id, lead.id, role.id]).size).toBe(3);

    const snapshot = await bench.browser.call('snapshot', { params: { id: bench.projectId } });
    expect(snapshot.leadSessionId).toBe(lead.id);
    // Only the worker uses a worker slot.
    expect((await bench.browser.call('system')).slots).toMatchObject({ worker: { inUse: 1 }, lead: { inUse: 2 } });
    expect((await messages(lead.id)).map(([, body]) => body)).toEqual(['Plan something']);
    expect((await messages(role.id)).map(([, body]) => body)).toEqual(['And what do you think?']);
  });

  it('goes on in the same conversation, reads what was queued, and is interrupted by a message', async () => {
    await start([{ ...adviser(say('One')), times: 1 }, { ...adviser(...idle), times: 1 }, adviser(say('Three'))]);
    await ask('First');
    await endedTurns(1);
    await ask('Second');
    const { id } = await running(chat);
    await ask('Queued');
    await sleep(100);
    expect(turnsOf(id)).toBe(2);
    await ask('Now this', 'interrupt');
    await endedTurns(3);
    expect(turnsOf(id)).toBe(3);
    const last = requests().at(-1);
    expect(last?.resumeRef).toBe(chat()?.providerRef);
    expect(last?.prompt).toMatch(/Your last turn was interrupted[\s\S]*> Second[\s\S]*> Queued[\s\S]*> Now this/);
    expect(stateOf().pausedReason).toBeNull();
  });

  it('stays stopped by itself, also after a restart, until the owner writes or resumes it', async () => {
    await start([adviser(...idle), manager(say('Hello'))]);
    await ask('Think long');
    const { id } = await running(chat);
    expect(await bench.browser.call('interruptSession', { params: { id } })).toEqual({ interrupted: true });
    await endedTurns(1);
    await bench.restart();
    // The Manager isn't paused with it, and a word to the Manager doesn't resume it.
    await bench.say('Hi');
    await endedTurns(2);
    const { project } = await bench.browser.call('snapshot', { params: { id: bench.projectId } });
    expect(project).toMatchObject({ leadPausedReason: null, roleChats: [{ role: 'backend', pausedReason: 'Stopped by you' }] });
    expect(turnsOf(id)).toBe(1);

    expect((await bench.browser.call('resumeRole', params())).roleChats).toMatchObject([{ pausedReason: null }]);
    await bench.until('the next turn', () => turnsOf(id) === 2);
    expect(bench.events('lead.paused')).toEqual([]);
  });

  it('goes on after the app was stopped in the middle of a turn', async () => {
    await start([adviser(...idle)]);
    await ask('Think long');
    const { id } = await running(chat);
    await bench.restart();
    await bench.until('the next turn', () => turnsOf(id) === 2);
    expect(requests().at(-1)?.prompt).toMatch(/Your last turn was interrupted[\s\S]*may be a repeat[\s\S]*> Think long/);
  });

  it('pauses after two failures and says who failed', async () => {
    await start([adviser({ type: 'crash' })]);
    await ask('Go');
    await bench.until('the pause', () => stateOf().pausedReason !== null);
    expect(stateOf().pausedReason).toMatch(/^Backend failed 2 times in a row/);
    expect(bench.app.store.read.project(bench.projectId)?.leadPausedReason).toBeNull();
    expect(bench.events('role.chat').at(-1)).toMatchObject({ payload: { chat: { role: 'backend', pausedReason: expect.stringContaining('failed') } } });
  });

  it('says why nobody answers', async () => {
    await start([adviser(say('Hi'))], { bindings: { backend: [] } });
    await ask('Anyone?');
    await bench.until('the reason', () => stateOf().wait[0]?.code === 'no_binding');
    const { project } = await bench.browser.call('snapshot', { params: { id: bench.projectId } });
    expect(project).toMatchObject({ leadWait: [], roleChats: [{ role: 'backend', wait: [{ code: 'no_binding' }] }] });
    await bench.bind('backend', [[CLAUDE, null]]);
    await endedTurns(1);
    expect(stateOf().wait).toEqual([]);
  });
});

describe('the next conversation with a role', () => {
  it('starts from a handoff when the role changes or the owner wants a new one', async () => {
    await start([adviser(say('I would paint it blue'))]);
    await ask('Remember the door');
    await endedTurns(1);
    const first = chat()!.id;
    await bench.browser.call('saveRole', { ...params(), body: { title: 'Backend', access: 'write', instructions: 'Answer in Danish.', bindings: [{ accountId: CODEX, rank: 0, model: null }] } });
    expect(chat()).toBeNull();
    await ask('Which colour?');
    await endedTurns(2);
    expect(chat()!.id).not.toBe(first);
    expect(requests().at(-1)).toMatchObject({ instructions: expect.stringContaining('Answer in Danish.'), prompt: expect.stringMatching(/Remember the door[\s\S]*I would paint it blue/) });

    await bench.browser.call('newRoleSession', params());
    expect(chat()).toBeNull();
    await ask('Again');
    await endedTurns(3);
    await bench.browser.call('updateSession', { params: { id: chat()!.id }, body: { archived: true } });
    expect(chat()).toBeNull();
    expect(bench.app.store.read.lastLeadSession(bench.projectId)).toBeNull();
  });

  it('ends with the role, but not while it answers', async () => {
    await start([adviser(...idle)]);
    await ask('Think long');
    const { id } = await running(chat);
    expect((await bench.browser.ask('deleteRole', params())).json.error.code).toBe('busy');
    expect((await bench.browser.ask('newRoleSession', params())).json.error.code).toBe('busy');
    await bench.browser.call('interruptSession', { params: { id } });
    await endedTurns(1);
    await bench.browser.call('deleteRole', params());
    expect(bench.app.store.read.session(id)?.endedAt).not.toBeNull();
    const refused = async (to: string) => (await bench.browser.ask('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: to as 'lead', body: 'Hi', mode: 'queue' } })).json.error.code;
    expect(await refused('role:backend')).toBe('not_found');
    // The Manager has one address and one conversation.
    expect(await refused('role:lead')).toBe('invalid');
    // Every page learns that its pause is gone.
    expect(bench.events('project.updated').at(-1)).toMatchObject({ payload: { project: { roleChats: [] } } });
  });

  it('knows nothing of a deleted role with the same name', async () => {
    await start([{ ...adviser(...idle), times: 1 }, adviser(say('Hello'))]);
    await ask('The old secret');
    const { id } = await running(chat);
    // Earlier than that, the simulated agent hasn't used up its first script.
    await bench.until('its first words', () => bench.events('turn.text').length > 0);
    await bench.browser.call('interruptSession', { params: { id } });
    await endedTurns(1);
    await bench.browser.call('deleteRole', params());
    await bench.browser.call('saveRole', { ...params(), body: { title: 'Backend', access: 'write', instructions: '', bindings: [{ accountId: CODEX, rank: 0, model: null }] } });
    await ask('Who are you?');
    await endedTurns(2);
    const prompt = requests().at(-1)?.prompt;
    expect(prompt).toContain('Who are you?');
    expect(prompt).not.toMatch(/The old secret|Your last turn/);
  });
});

it('is answered by a simulated agent too', async () => {
  await start(demoScripts());
  await ask('What is left to do?');
  await endedTurns(1);
  expect((await messages(chat()!.id)).at(-1)).toEqual(['role:backend', expect.stringMatching(/You asked: What is left to do\?[\s\S]*Nothing is planned yet\.[\s\S]*I only read/)]);
});
