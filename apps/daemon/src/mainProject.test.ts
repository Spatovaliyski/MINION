import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes, TEAM_TEMPLATE, type Id, type MainState, type RouteName, type ToolName } from '@orc/contracts';
import { newKey } from './testing/bench.ts';
import { CLAUDE, idle, manager, startTeam, worker, type TeamBench } from './testing/team-bench.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const SHA = 'a'.repeat(40);
/** As if the project had been handed over, or as if that were under way. */
const setMain = (state: MainState, projectId = bench.projectId): void => {
  const { store } = bench.app;
  store.tx(w => {
    if (!w.machine('mac')) w.pairMachine({ id: 'mac', name: 'Mac', pin: 'pin', publicKey: 'key', addresses: [], system: 'macos', version: '1', pairedAt: Date.now() });
    w.setProjectMain(projectId, { state, machineId: state === 'here' ? null : 'mac', epoch: store.read.project(projectId)!.mainEpoch });
  });
};
const atWork = async (find: () => { id: Id } | null): Promise<Id> => {
  const { id } = await bench.until('a session', find);
  await bench.until('its agent', () => bench.app.store.read.runningTurn(id) && bench.events('turn.text').some(event => event.sessionId === id));
  return id;
};

/** Of a project, and allowed wherever it is decided about. A terminal is the owner's own hand in a folder of this PC. */
const HARMLESS: ReadonlySet<RouteName> = new Set<RouteName>(['openProject', 'openTerminal', 'addProject', 'checkFolder', 'interruptSession', 'discardVideo']);
/** They change who decides or who helps, and bring rules of their own. */
const OF_OTHER_COMPUTERS: ReadonlySet<RouteName> = new Set<RouteName>(['setProjectMachines', 'continueHere', 'proposeHandover', 'recoverMain', 'chooseMain']);

describe('a project that another computer decides about', () => {
  it('refuses every route that would change it, and still shows everything', async () => {
    bench = await startTeam([], { bindings: { backend: [], frontend: [CLAUDE] } });
    const { store } = bench.app;
    const { projectId, browser } = bench;
    const taskId = await bench.addTask();
    const now = Date.now();
    store.tx(w => {
      w.createSession({ id: 'chat', projectId, taskId: null, role: 'frontend', accountId: CLAUDE, title: 'Chat', createdAt: now });
      w.startTurn({ id: 'turn', sessionId: 'chat', prompt: 'x', startedAt: now, messageIds: [] });
      w.createMessage({ id: 'message', idempotencyKey: newKey(), projectId, taskId, sessionId: null, sender: 'owner', recipient: `task:${taskId}`, body: 'Hi', badge: null, source: null, wakes: true, createdAt: now });
      w.createNote({ id: 'note', projectId, text: 'Note', author: { by: 'owner' }, pinned: false, approved: true, createdAt: now, updatedAt: now, files: [], isOutdated: false, usedAt: now, retiredAt: null });
      w.createHold({ id: 'hold', projectId, taskId, questionId: null, kind: 'owner_paused', createdBy: 'owner', reason: '', expiresAt: null, createdAt: now });
      w.createQuestion({ id: 'question', projectId, sessionId: 'chat', turnId: 'turn', audience: 'owner', askedBy: 'role:frontend', body: 'Which?', options: [], createdAt: now });
      for (const [id, detail] of [
        ['merge', { kind: 'merge', headSha: SHA, recommendation: null }],
        ['tool', { kind: 'tool', name: 'x', input: {} }],
      ] as const) w.createApproval({ id, projectId, turnId: id === 'tool' ? 'turn' : null, taskId, title: id, detail, createdAt: now });
      w.addCommandRule({ id: 'rule', projectId, shell: 'bash', folder: 'x', command: 'ls', createdAt: now });
      w.endTurn('turn', { outcome: 'ok', at: now });
    });
    const project = { id: projectId };
    const remote = { name: 'origin', address: 'https://example.com/x.git', branch: 'main' };
    const role = { title: 'Backend', access: 'write', instructions: '', bindings: [] };
    const inputs: Partial<Record<RouteName, object[]>> = {
      replaceTeam: [{ params: project, body: { team: TEAM_TEMPLATE.map(({ name, title, access, instructions }) => ({ name, title, access, instructions })) } }],
      updateProject: [{ params: project, body: { name: 'Other' } }],
      setApprovalMode: [{ params: project, body: { mode: 'full' } }],
      setAutonomy: [{ params: project, body: { level: 'own' } }],
      setCopyFiles: [{ params: project, body: { files: ['.env'] } }],
      saveRules: [{ params: project, body: { rules: 'Other rules' } }],
      removeProject: [{ params: project }],
      // With a hash that would otherwise be answered with `stale`.
      saveFile: [{ params: project, body: { path: 'README.md', text: 'Changed', hash: '0'.repeat(64) } }, { params: project, body: { taskId, path: 'README.md', text: 'Changed', hash: '0'.repeat(64) } }],
      // One that is there already would be a `conflict`.
      makeFile: [{ params: project, body: { path: 'README.md' } }, { params: project, body: { taskId, path: 'README.md' } }],
      renameFile: [{ params: project, body: { path: 'README.md', name: 'README.md' } }, { params: project, body: { taskId, path: 'README.md', name: 'README.md' } }],
      push: [{ params: project, body: { headSha: SHA, fromSha: null, remote } }],
      saveRole: [{ params: { ...project, name: 'backend' }, body: role }],
      deleteRole: [{ params: { ...project, name: 'backend' } }],
      createNote: [{ body: { projectId, text: 'Another' } }],
      updateNote: [{ params: { id: 'note' }, body: { text: 'Changed' } }],
      deleteNote: [{ params: { id: 'note' } }],
      reindex: [{ params: project }],
      sendMessage: ['lead', `task:${taskId}`, 'role:frontend'].map(to => ({ params: project, body: { idempotencyKey: newKey(), to, body: 'Go', mode: 'queue' } })),
      editMessage: [{ params: { ...project, messageId: 'message' }, body: { body: 'Changed', keepPictures: [] } }],
      resumeLead: [{ params: project }],
      newLeadSession: [{ params: project }],
      resumeRole: [{ params: { ...project, name: 'frontend' } }],
      newRoleSession: [{ params: { ...project, name: 'frontend' } }],
      updateSession: [{ params: { id: 'chat' }, body: { title: 'Changed' } }],
      archiveEndedSessions: [{ params: project }],
      answerQuestion: [{ params: { id: 'question' }, body: { answer: 'This' } }],
      answerQuestions: [{ params: project, body: { answers: [{ questionId: 'question', given: { answer: 'This' } }] } }],
      createTask: [{ params: project, body: { title: 'T', brief: 'B', acceptance: 'A', role: 'backend' } }],
      updateTask: [{ priority: 3 }, { backlog: true }].map(body => ({ params: { id: taskId }, body })),
      clearTasks: [{ params: project, body: { cleared: true } }],
      taskAction: [
        { action: 'approve_merge', headSha: SHA }, { action: 'allow_push', allowed: true }, { action: 'accept_report', reportId: 'x' }, { action: 'request_changes', message: 'x' },
        { action: 'resolve' }, { action: 'close' }, { action: 'cancel' }, { action: 'discard_worktree' }, { action: 'retry_merge' }, { action: 'take_back' },
      ].map(body => ({ params: { id: taskId }, body })),
      createHold: [{ body: { kind: 'owner_paused', projectId } }],
      releaseHold: [{ params: { id: 'hold' } }],
      decideApproval: ['merge', 'tool'].map(id => ({ params: { id }, body: { decision: 'allow', headSha: SHA } })),
      deleteCommandRule: [{ params: { id: 'rule' } }],
    };
    // A new route has to say here what it does, or to be left out on purpose.
    const changing = (Object.keys(routes) as RouteName[]).filter(name => routes[name].method !== 'GET' && /\/(projects|tasks|holds|notes|approvals|questions|sessions|command-rules)\b/.test(routes[name].path));
    expect(Object.keys(inputs).toSorted()).toEqual(changing.filter(name => !HARMLESS.has(name) && !OF_OTHER_COMPUTERS.has(name)).toSorted());

    await bench.until('the index', () => store.read.brainStatus(projectId).state === 'ready');
    for (const state of ['elsewhere', 'arrived', 'conflict'] as const) {
      setMain(state);
      const before = store.read.latestSeq();
      const answers = await Promise.all(
        // What is only a copy to read can be taken out of the app.
        Object.entries(inputs).filter(([name]) => name !== 'removeProject' || state !== 'elsewhere').flatMap(([name, list]) => list.map(async input => [name, (await browser.ask(name as RouteName, input as never)).json.error?.code])),
      );
      expect(answers).toEqual(answers.map(([name]) => [name, 'rule_broken']));
      expect(store.read.latestSeq()).toBe(before);
    }

    setMain('elsewhere');
    for (const [name, input] of [
      ['getProject', { params: project }], ['snapshot', { params: project }], ['projectConfig', { params: project }], ['projectUsage', { params: project }], ['listRoles', { params: project }],
      ['listSessions', { params: project, query: { archived: false } }], ['timeline', { params: { id: 'chat' }, query: {} }], ['getTask', { params: { id: taskId } }],
      ['listNotes', { query: { projectId } }], ['searchProject', { params: project, query: { q: 'test' } }], ['listCommandRules', { params: project }], ['getPush', { params: project }],
      ['projectFiles', { params: project, query: {} }], ['projectFile', { params: project, query: { path: 'README.md' } }], ['projectSymbol', { params: project, query: { name: 'x' } }],
      ['searchFiles', { params: project, query: { text: 'x', reader: 'page' } }],
    ] as const) expect([name, (await browser.ask(name, input as never)).status]).toEqual([name, 200]);
    // Notes for all projects are this computer's own.
    expect((await browser.ask('createNote', { body: { projectId: null, text: 'For all' } })).status).toBe(200);

    // While it moves, this computer still decides.
    setMain('moving');
    expect((await browser.call('updateTask', { params: { id: taskId }, body: { priority: 3 } })).priority).toBe(3);
    setMain('here');
    await browser.call('decideApproval', { params: { id: 'tool' }, body: { decision: 'deny' } }).catch(() => {});
    await browser.call('deleteCommandRule', { params: { id: 'rule' } });
    expect(store.read.commandRules(projectId)).toEqual([]);
  });

  it('refuses the tools that change something to the agents that still run, and lets the owner stop them', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)]);
    const { read } = bench.app.store;
    const taskId = await bench.addTask();
    const session = await atWork(() => read.openTaskSession(taskId));
    await bench.say('Go');
    const lead = await atWork(() => read.openLeadSession(bench.projectId));
    const saved = await bench.call(session, 'save_note', { text: 'Before' }, 9_001);
    expect(saved.ok).toBe(true);

    setMain('elsewhere');
    const calls: [Id, ToolName, Record<string, unknown>][] = [
      [lead, 'create_task', { title: 't', brief: 'b', acceptance: 'a', role: 'backend' }],
      [lead, 'update_task', { taskId, priority: 1 }],
      [lead, 'ask_owner', { question: 'x', taskIds: [] }],
      [lead, 'request_push', {}],
      [lead, 'save_note', { text: 'x' }],
      [session, 'submit_result', { summary: 'x' }],
      [session, 'ask_lead', { question: 'x' }],
      [session, 'save_note', { text: 'x' }],
      [session, 'save_handoff', { goal: 'x', decisions: [], done: [], checks: [], remaining: [], risks: [] }],
    ];
    const before = read.latestSeq();
    for (const [id, tool, input] of calls) expect([tool, await bench.call(id, tool, input)]).toEqual([tool, { ok: false, value: expect.stringContaining('Another computer decides about this project') }]);
    expect(read.latestSeq()).toBe(before);
    // A repeat of an earlier call still gets its answer.
    expect(await bench.call(session, 'save_note', { text: 'Before' }, 9_001)).toEqual(saved);
    expect((await bench.call(lead, 'get_board', {})).ok).toBe(true);
    expect((await bench.call(session, 'get_task', {})).ok).toBe(true);

    for (const id of [session, lead]) expect(await bench.browser.call('interruptSession', { params: { id } })).toEqual({ interrupted: true });
    await bench.until('both ends', () => bench.events('turn.ended').length === 2);
    expect((await bench.browser.ask('interruptSession', { params: { id: lead } })).json.error.code).toBe('rule_broken');
  });
});

describe('what happens by itself', () => {
  it('starts nothing in a project that moves, and goes on when it is back', async () => {
    bench = await startTeam([worker(...idle)]);
    const { store } = bench.app;
    setMain('moving');
    const taskId = await bench.addTask();
    await bench.until('a reason', () => bench.task(taskId).wait[0]);
    expect(bench.task(taskId)).toMatchObject({ state: 'ready', wait: [{ code: 'handover', machineId: 'mac' }] });
    setMain('elsewhere');
    bench.pass(1000);
    await sleep(200);
    expect(bench.task(taskId).state).toBe('ready');
    setMain('here');
    bench.pass(1000);
    await bench.inState(taskId, 'running');
    expect(store.read.task(taskId)?.machineId).toBeNull();
  });

  it('gives a task back when its project left while the folder was made', async () => {
    bench = await startTeam([worker(...idle)]);
    await bench.commit({
      'minion.json': JSON.stringify({ setup: 'node wait.cjs', gates: [] }),
      'wait.cjs': "const fs = require('node:fs'); fs.writeFileSync('began', ''); const end = Date.now() + 60_000; const look = () => (fs.existsSync('go') || Date.now() > end ? null : setTimeout(look, 20)); look();",
    });
    const taskId = await bench.addTask();
    const folder = await bench.until('the setup', () => {
      const { worktree } = bench.task(taskId);
      return worktree !== null && existsSync(path.join(worktree, 'began')) && worktree;
    });
    setMain('moving');
    writeFileSync(path.join(folder, 'go'), '');
    expect(await bench.inState(taskId, 'ready')).toMatchObject({ lastError: null });
    expect(bench.events('turn.started')).toEqual([]);
  });

  it('leaves holds, pushes, old folders and limits alone', async () => {
    bench = await startTeam([], { bindings: { backend: [], frontend: [CLAUDE] } });
    const { store } = bench.app;
    const { projectId } = bench;
    const other = await bench.addProject('other');
    for (const id of [projectId, other.projectId]) await bench.until('the index', () => store.read.brainStatus(id).state === 'ready');
    const tasks = new Map<Id, Id>();
    for (const id of [projectId, other.projectId]) tasks.set(id, await bench.addTask({ projectId: id }));
    setMain('elsewhere');
    const at = Date.now();
    store.tx(w => {
      for (const [project, taskId] of tasks) {
        w.createHold({ id: `hold-${project}`, projectId: project, taskId, questionId: null, kind: 'owner_testing', createdBy: 'owner', reason: '', expiresAt: at + 1, createdAt: at });
        w.savePush(project, { due: 'x' });
      }
      w.saveQuota(CLAUDE, [{ label: '5h', minutes: 300, usedPct: 90, resetsAt: at + 3_600_000, model: null, source: 'test', observedAt: at }]);
      w.emit({ type: 'quota.updated', payload: { accountId: CLAUDE, readings: w.quotaReadings(CLAUDE), limitedUntil: null }, projectId: null, at });
      for (const project of tasks.keys()) w.emit({ type: 'push.changed', payload: { projectId: project }, projectId: project, at });
    });
    bench.pass(10_000);
    const isDone = (id: Id) => ({
      hold: store.read.hold(`hold-${id}`)?.releasedAt !== null,
      push: store.read.push(id).due === null,
      quota: store.read.pendingMessages(id, 'lead').some(({ body }) => body.includes('90 %')),
    });
    await bench.until('the other project', () => Object.values(isDone(other.projectId)).every(Boolean));
    expect(isDone(projectId)).toEqual({ hold: false, push: false, quota: false });
    setMain('here');
    bench.pass(6_000);
    await bench.until('this project', () => isDone(projectId).hold && isDone(projectId).push);
  });
});
