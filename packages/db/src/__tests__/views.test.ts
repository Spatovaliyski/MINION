import { describe, expect, it } from 'vitest';
import {
  AUTO_MODEL, eventSchemas, overviewSchema, projectSnapshotSchema, questionLine, taskDetailSchema, timelinePageSchema, type Candidate, type MachineLimits, type Store, type TimelineItem,
} from '@orc/contracts';
import {
  begin, emit, HOUR, MINUTE, move, newAccount, newHold, newProject, newSession, newTask, NOW, say, seeded, SHA, SHA2, startTurn, text,
} from './fixture.ts';

const machine: MachineLimits = { leadSlots: 2, workerSlots: 3, resourceBlock: null };

const short = (item: TimelineItem): string => {
  switch (item.kind) {
    case 'message': return `message ${item.message.id}`;
    case 'text': return `text ${item.block}=${item.text}${item.final ? '.' : '…'}`;
    case 'tool': return `tool ${item.name} ${item.status} ${item.summary}`;
    case 'turn': return `turn ${item.turnId} ${item.state}`;
    case 'question': return `question ${item.question.id} ${item.question.answer ?? 'open'}`;
    case 'approval': return `approval ${item.approval.id} ${item.approval.status}`;
  }
};
const lines = (store: Store, sessionId: string, page: { before?: number; limit: number } = { limit: 50 }): string[] =>
  timelinePageSchema.parse(store.read.timeline(sessionId, page)).items.map(short);

describe('timeline', () => {
  it('has the answer with the message that brought the question, unless the writer only claims to have asked it', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null));
      w.createTask(newTask('t9'));
      w.createSession(newSession('s9', 't9'));
      begin(w, 'u9', 's9');
      w.createQuestion({ id: 'q9', projectId: 'p1', sessionId: 's9', turnId: 'u9', audience: 'lead', askedBy: 'task:t9', body: 'Which colour?', options: [], createdAt: NOW });
      say(w, 'm1', { sender: 'task:t9', recipient: 'lead', body: `Which colour?\n\n${questionLine('q9')}` });
      say(w, 'm2', { sender: 'task:t1', recipient: 'lead', body: `Mine\n\n${questionLine('q9')}` });
      begin(w, 'u1', 'l1', ['m1', 'm2']);
    });
    const questions = () => store.read.timeline('l1', { limit: 50 }).items.flatMap(item => (item.kind === 'message' ? [item.question?.answer] : []));
    expect(questions()).toEqual([undefined, undefined]);
    store.tx(w => w.answerQuestion('q9', 'Blue', NOW));
    expect(questions()).toEqual(['Blue', undefined]);
  });

  const withLead = () => {
    const store = seeded();
    store.tx(w => w.createSession(newSession('l1', null)));
    return store;
  };

  it('joins text pieces, lets the final text replace them, and shows a cut-off block as such', () => {
    const store = withLead();
    store.tx(w => {
      begin(w, 'u1', 'l1');
      text(w, 'l1', 'u1', 'a', 'Hel');
      text(w, 'l1', 'u1', 'b', 'Oth');
      text(w, 'l1', 'u1', 'a', 'lo');
    });
    expect(lines(store, 'l1')).toEqual(['turn u1 running', 'text a=Hello…', 'text b=Oth…']);
    store.tx(w => {
      text(w, 'l1', 'u1', 'a', 'Hello!', true);
      text(w, 'l1', 'u1', 'a', 'too late');
      w.endTurn('u1', { outcome: 'interrupted', reason: 'Stopped', at: NOW + 5 });
    });
    expect(lines(store, 'l1')).toEqual(['turn u1 interrupted', 'text a=Hello!.', 'text b=Oth…']);
    expect(store.read.timeline('l1', { limit: 5 }).items[0]).toMatchObject({ reason: 'Stopped', endedAt: NOW + 5, seq: 1 });
  });

  it('shows tools, questions and approvals in their current state at their first place', () => {
    const store = withLead();
    const tool = (callId: string, phase: 'start' | 'end', summary: string, ok?: boolean) =>
      store.tx(w => emit(w, 'turn.tool', { turnId: 'u1', callId, name: 'Read', summary, phase, ok }, 'l1'));
    store.tx(w => begin(w, 'u1', 'l1'));
    tool('c1', 'start', 'one');
    tool('c2', 'start', 'two');
    tool('c3', 'start', 'three');
    store.tx(w => {
      w.createQuestion({ id: 'q1', projectId: 'p1', sessionId: 'l1', turnId: 'u1', audience: 'owner', askedBy: 'lead', body: '?', options: [], createdAt: NOW });
      const question = w.questionView('q1');
      if (question) emit(w, 'question.created', { question }, 'l1');
      w.createApproval({ id: 'ap1', projectId: 'p1', turnId: 'u1', taskId: null, title: 'Run', detail: { kind: 'command', command: 'ls', cwd: null }, createdAt: NOW });
      const approval = w.approval('ap1');
      if (approval) emit(w, 'approval.created', { approval }, 'l1');
    });
    tool('c1', 'end', '', true);
    tool('c2', 'end', 'two failed', false);
    expect(lines(store, 'l1')).toEqual([
      'turn u1 running', 'tool Read ok one', 'tool Read failed two failed', 'tool Read running three', 'question q1 open', 'approval ap1 pending',
    ]);
    store.tx(w => {
      w.answerQuestion('q1', 'yes', NOW);
      w.resolveApproval('ap1', 'expired', NOW);
      w.endTurn('u1', { outcome: 'ok', at: NOW });
    });
    expect(lines(store, 'l1').slice(3)).toEqual(['tool Read unknown three', 'question q1 yes', 'approval ap1 expired']);
  });

  it('shows a message to its sender and to the session that read it', () => {
    const store = withLead();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('s1', 't1'));
      say(w, 'first'); // Before any session: nobody has read it yet.
      say(w, 'report', { sender: 'task:t1', sessionId: 's1', taskId: 't1' });
    });
    expect(lines(store, 'l1')).toEqual([]);
    expect(lines(store, 's1')).toEqual(['message report']);
    store.tx(w => begin(w, 'u1', 'l1', ['first', 'report']));
    expect(lines(store, 'l1')).toEqual(['message first', 'message report', 'turn u1 running']);
    expect(lines(store, 's1')).toEqual(['message report']);
    store.tx(w => w.endTurn('u1', { outcome: 'limit', at: NOW }));
    expect(lines(store, 'l1')).toEqual(['turn u1 limit']);
  });

  it('shows an answer once, as the message in place of its text block', () => {
    const store = withLead();
    store.tx(w => {
      begin(w, 'u1', 'l1');
      text(w, 'l1', 'u1', 'think', 'Looking', true);
      text(w, 'l1', 'u1', 'last', 'Done', true);
      say(w, 'answer', { sender: 'lead', recipient: 'owner', sessionId: 'l1', source: { turnId: 'u1', block: 'last' } });
    });
    expect(lines(store, 'l1')).toEqual(['turn u1 running', 'text think=Looking.', 'message answer']);
  });

  it('pages back to the start without losing or repeating a row', () => {
    const store = withLead();
    store.tx(w => {
      begin(w, 'u1', 'l1');
      for (let i = 0; i < 7; i++) {
        text(w, 'l1', 'u1', `b${i}`, `${i}`);
        say(w, `m${i}`, { sessionId: 'l1' });
        text(w, 'l1', 'u1', `b${i}`, 'x');
      }
    });
    const all = lines(store, 'l1');
    expect(all).toHaveLength(15);
    for (const limit of [1, 4, 5, 15]) {
      const pages: string[][] = [];
      let before: number | undefined;
      do {
        const page = store.read.timeline('l1', { before, limit });
        pages.unshift(page.items.map(short));
        before = page.nextBefore ?? undefined;
      } while (before !== undefined);
      expect(pages.flat()).toEqual(all);
      expect(pages).toHaveLength(Math.ceil(15 / limit));
    }
    expect(store.read.timeline('l1', { limit: 1 }).seq).toBe(store.read.latestSeq());
    expect(store.read.timeline('nope', { limit: 5 })).toEqual({ items: [], nextBefore: null, seq: store.read.latestSeq() });
  });

  it('keeps text and positions when pieces are pruned, and raises the replay floor', () => {
    const store = withLead();
    store.tx(w => {
      begin(w, 'u1', 'l1');
      text(w, 'l1', 'u1', 'a', 'H');
      text(w, 'l1', 'u1', 'a', 'e');
      text(w, 'l1', 'u1', 'cut', 'x');
      text(w, 'l1', 'u1', 'cut', 'y');
      text(w, 'l1', 'u1', 'a', 'y'); // seq 6
      text(w, 'l1', 'u1', 'a', 'Hey', true);
    });
    expect(store.tx(w => w.pruneTextPieces(NOW + HOUR))).toBe(0);
    store.tx(w => w.endTurn('u1', { outcome: 'ok', at: NOW + 5 }));
    expect(store.tx(w => w.pruneTextPieces(NOW + 5))).toBe(0);
    expect(store.read.replayFloor()).toBe(0);

    const before = store.read.timeline('l1', { limit: 50 });
    expect(store.tx(w => w.pruneTextPieces(NOW + 6))).toBe(2);
    expect(store.read.timeline('l1', { limit: 50 })).toEqual(before);
    expect(store.read.replayFloor()).toBe(6);
    expect(store.read.latestSeq()).toBe(7);
    expect(store.tx(w => w.pruneTextPieces(NOW + 6))).toBe(0);
    expect(store.read.replayFloor()).toBe(6);
  });
});

describe('scheduler input', () => {
  const input = (store: Store, now = NOW) => store.read.schedulerInput(now, machine);
  const candidate = (store: Store, id: string, now = NOW): Candidate | undefined => input(store, now).candidates.find(c => c.id === id);

  it('lists every ready task with all that can hold it back', () => {
    const store = seeded();
    store.tx(w => {
      w.updateProject('p1', { approvalMode: 'full' });
      w.createTask(newTask('done'));
      w.createTask(newTask('gone'));
      w.createTask(newTask('nothing'));
      w.createTask(newTask('t1', { priority: 4, dependsOn: ['done', 'gone', 'nothing'] }));
      w.createTask(newTask('t2'));
      move(w, 'done', 'merged');
      move(w, 'gone', 'cancelled');
      move(w, 'nothing', 'closed');
      w.createSession(newSession('s1', 't1'));
      w.updateTask('t1', { notBefore: NOW + 1 }, NOW);
      w.updateTask('t2', { notBefore: NOW }, NOW);
      w.createHold(newHold('mine', { taskId: 't1' }));
      w.createHold(newHold('all', { kind: 'owner_testing', expiresAt: NOW + 1 }));
      w.createHold(newHold('over', { expiresAt: NOW }));
      w.createHold(newHold('released'));
      w.releaseHold('released', NOW);
    });
    expect(input(store).candidates.map(c => c.id)).toEqual(['t1', 't2']);
    expect(candidate(store, 't1')).toEqual({
      lane: 'worker', isOff: false, id: 't1', projectId: 'p1', access: 'write', fullAccess: true, priority: 4, createdAt: NOW,
      notBefore: { at: NOW + 1, why: 'backoff' }, pausedReason: null, boundAccountId: 'a1', bindings: [{ accountId: 'a1', rank: 0, model: null }],
      holds: [
        { id: 'mine', kind: 'owner_paused', reason: 'Wait', expiresAt: null },
        { id: 'all', kind: 'owner_testing', reason: 'Wait', expiresAt: NOW + 1 },
      ],
      unmergedDeps: [{ id: 'gone', title: 'Task gone', state: 'cancelled' }],
    });
    expect(candidate(store, 't2')).toMatchObject({ notBefore: null, boundAccountId: null, holds: [{ id: 'all' }], unmergedDeps: [] });
  });

  it('leaves parked and cleared tasks out of what is counted', () => {
    const store = seeded();
    const progress = () => store.read.projectView('p1')?.progress;
    const before = progress()!;
    store.tx(w => {
      w.createTask(newTask('parked', { backlog: true }));
      w.createTask(newTask('merged'));
      move(w, 'merged', 'merged');
    });
    expect(progress()).toEqual({ merged: before.merged + 1, total: before.total + 1 });
    expect(store.read.schedulerInput(NOW, machine).candidates.find(({ id }) => id === 'parked')).toMatchObject({ backlog: true });
    store.tx(w => w.updateTask('merged', { clearedAt: NOW }, NOW));
    expect(progress()).toEqual(before);
    expect(store.read.taskView('merged')).toMatchObject({ clearedAt: NOW, state: 'merged' });
  });

  it('offers a lead only when a message wakes it and it is not running', () => {
    const store = seeded();
    store.tx(w => {
      w.createHold(newHold('all'));
      say(w, 'quiet', { sender: 'system', wakes: false });
    });
    expect(candidate(store, 'p1')).toBeUndefined();
    store.tx(w => say(w, 'report', { sender: 'task:x' }));
    expect(candidate(store, 'p1')).toMatchObject({ lane: 'lead', access: 'read', notBefore: { at: NOW + 10_000, why: 'batching' }, holds: [], boundAccountId: null });
    expect(candidate(store, 'p1', NOW + 10_000)?.notBefore).toBeNull();
    store.tx(w => say(w, 'hello'));
    expect(candidate(store, 'p1')?.notBefore).toBeNull();
    store.tx(w => w.updateProject('p1', { leadNotBefore: NOW + MINUTE, leadPausedReason: 'Too many turns' }));
    expect(candidate(store, 'p1')).toMatchObject({ notBefore: { at: NOW + MINUTE, why: 'backoff' }, pausedReason: 'Too many turns' });
    store.tx(w => {
      w.createSession(newSession('l1', null));
      startTurn(w, 'u1', 'l1', ['hello']);
    });
    expect(candidate(store, 'p1')).toBeUndefined();
    store.tx(w => w.archiveProject('p1', NOW));
    expect(input(store).projects.size).toBe(0);
  });

  it('counts running work before, during and after its turn', () => {
    const store = seeded();
    const use = () => ({ ...input(store).slots, project: input(store).projects.get('p1')?.workersRunning, account: input(store).accounts.get('a1')?.running, shown: store.read.accountView('a1')?.running });
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('s1', 't1'));
      w.createSession(newSession('l1', null));
    });
    expect(use()).toEqual({ lead: { total: 2, inUse: 0, advisers: 0 }, worker: { total: 3, inUse: 0 }, project: 0, account: 0, shown: 0 });
    // Dispatched, its worktree is still being prepared.
    store.tx(w => move(w, 't1', 'running'));
    expect(use()).toMatchObject({ worker: { inUse: 1 }, project: 1, account: 1, shown: 0 });
    store.tx(w => {
      startTurn(w, 'u1', 's1');
      startTurn(w, 'u2', 'l1');
      w.startGateRun({ id: 'g1', taskId: 't1', phase: 'verify', gate: 'test', sha: SHA, configHash: 'c', logPath: 'x', startedAt: NOW });
    });
    expect(use()).toMatchObject({ lead: { inUse: 1 }, worker: { inUse: 2 }, project: 2, account: 1, shown: 2 });
    // Cancelled, but the agent has not stopped yet.
    store.tx(w => move(w, 't1', 'cancelled'));
    expect(use()).toMatchObject({ worker: { inUse: 2 }, project: 2, account: 1 });
    store.tx(w => w.endTurn('u1', { outcome: 'interrupted', at: NOW }));
    expect(use()).toMatchObject({ worker: { inUse: 1 }, project: 1, account: 0, shown: 1 });
  });

  it('counts workers per project, also for one that was just removed', () => {
    const store = seeded();
    store.tx(w => {
      w.createProject(newProject('p2'));
      w.saveRole('p2', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [] });
      for (const [id, projectId] of [['t1', 'p1'], ['t2', 'p2'], ['t3', 'p2']] as const) {
        w.createTask(newTask(id, { projectId }));
        move(w, id, 'running');
      }
    });
    const used = () => [...input(store).projects].map(([id, project]) => [id, project.workersRunning]);
    expect(used()).toEqual([['p1', 1], ['p2', 2]]);
    store.tx(w => w.archiveProject('p2', NOW));
    expect(used()).toEqual([['p1', 1]]);
    // Its agents still use the machine until they have stopped.
    expect(input(store).slots.worker.inUse).toBe(3);
  });

  it('gives each binding its model, and each account its blocks and windows', () => {
    const store = seeded();
    store.tx(w => {
      w.saveRole('p1', 'lead', { title: 'Boss', access: 'read', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: 'opus' }] });
      w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: 'sonnet' }] });
      w.createTask(newTask('t1'));
      say(w, 'hello');
      w.saveQuota('a1', [{ label: 'weekly-opus', minutes: null, usedPct: 99, resetsAt: null, model: 'opus', observedAt: NOW, source: 'test' }]);
      for (let i = 0; i < 3; i++) w.countStartFailure('a1', null, { signature: 's', reason: 'No program', at: NOW });
    });
    expect(input(store).candidates.map(c => [c.lane, c.bindings])).toEqual([
      ['lead', [{ accountId: 'a1', rank: 0, model: 'opus' }]],
      ['worker', [{ accountId: 'a1', rank: 0, model: 'sonnet' }]],
    ]);
    expect(input(store).accounts.get('a1')).toMatchObject({ blocked: [{ model: null, reason: 'No program' }], readings: [{ model: 'opus' }] });
  });

  it('gives Auto the model of the task, only on accounts that have it and never for the lead', () => {
    const store = seeded();
    const listed = (id: string) => ({ id, name: id, description: '', isDefault: false });
    store.tx(w => {
      w.createAccount(newAccount('x1', { provider: 'codex' }));
      w.updateAccount('a1', { models: [listed('opus'), listed('haiku')] });
      w.updateAccount('x1', { models: [listed('gpt-5-codex')] });
      const bindings = [{ accountId: 'a1', rank: 0, model: AUTO_MODEL }, { accountId: 'x1', rank: 1, model: AUTO_MODEL }];
      w.saveRole('p1', 'lead', { title: 'Boss', access: 'read', instructions: '', bindings });
      w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings });
      w.createTask(newTask('hard', { model: 'opus' }));
      w.createTask(newTask('codex', { model: 'gpt-5-codex' }));
      w.createTask(newTask('gone', { model: 'opus-3' }));
      w.createTask(newTask('open'));
      say(w, 'hello');
    });
    const models = Object.fromEntries(input(store).candidates.map(c => [c.id, Object.fromEntries(c.bindings.map(b => [b.accountId, b.model]))]));
    const usual = { a1: null, x1: null };
    expect(models).toEqual({ p1: usual, hard: { ...usual, a1: 'opus' }, codex: { ...usual, x1: 'gpt-5-codex' }, gone: usual, open: usual });
  });

  it('puts the accounts that have the chosen model first, but only where one of them is on Auto', () => {
    const store = seeded();
    const listed = (id: string) => ({ id, name: id, description: '', isDefault: false });
    store.tx(w => {
      w.createAccount(newAccount('x1', { provider: 'codex' }));
      w.createAccount(newAccount('x2', { provider: 'codex', auth: 'api_key' }));
      w.updateAccount('a1', { models: [listed('opus')] });
      for (const id of ['x1', 'x2']) w.updateAccount(id, { models: [listed('luna')] });
      const role = (name: string, models: (string | null)[]) => {
        const bindings = ['a1', 'x1', 'x2'].map((accountId, rank) => ({ accountId, rank: rank * 2, model: models[rank]! }));
        w.saveRole('p1', name, { title: name, access: 'write', instructions: '', bindings });
        for (const model of ['luna', null]) w.createTask(newTask(`${name}-${model}`, { role: name, model }));
      };
      role('auto', [AUTO_MODEL, AUTO_MODEL, AUTO_MODEL]);
      role('mixed', [AUTO_MODEL, 'luna', AUTO_MODEL]);
      role('fixed', [null, 'luna', 'luna']);
    });
    const order = Object.fromEntries(input(store).candidates.map(c => [c.id, c.bindings.toSorted((a, b) => a.rank - b.rank).map(b => b.accountId)]));
    const [byRank, chosenFirst] = [['a1', 'x1', 'x2'], ['x1', 'x2', 'a1']];
    expect(order).toEqual({ 'auto-luna': chosenFirst, 'auto-null': byRank, 'mixed-luna': chosenFirst, 'mixed-null': byRank, 'fixed-luna': byRank, 'fixed-null': byRank });
  });

  it('describes accounts, with a used-up budget blocked until next month', () => {
    const store = seeded();
    const january = Date.UTC(2027, 0, 1);
    store.tx(w => {
      w.createAccount(newAccount('k1', { auth: 'api_key', monthlyBudgetUsd: 10, sandbox: 'needs_setup', maxParallel: 1 }));
      w.createAccount(newAccount('gone', { provider: 'codex' }));
      w.createSession(newSession('l1', null, { accountId: 'k1' }));
      startTurn(w, 'u1', 'l1');
      w.endTurn('u1', { outcome: 'ok', costUsd: 9.5, at: NOW });
      w.removeAccount('gone', NOW);
    });
    expect([...input(store).accounts.keys()]).toEqual(['a1', 'k1']);
    expect(input(store).accounts.get('a1')).toMatchObject({ alias: 'a1', signedIn: true, canWrite: true, enabled: true, budgetBlockedUntil: null });
    expect(input(store).accounts.get('k1')).toMatchObject({ signedIn: false, canWrite: false, maxParallel: 1, budgetBlockedUntil: null });
    store.tx(w => {
      startTurn(w, 'u2', 'l1');
      w.endTurn('u2', { outcome: 'ok', costUsd: 0.5, at: NOW });
    });
    expect(input(store).accounts.get('k1')?.budgetBlockedUntil).toBe(january);
    expect(input(store, january).accounts.get('k1')?.budgetBlockedUntil).toBeNull();
  });

  it('gives turns back one hour after they started', () => {
    const store = seeded();
    const cap = (now: number) => input(store, now).projects.get('p1');
    store.tx(w => {
      w.updateProject('p1', { maxTurnsPerHour: 2 });
      w.createSession(newSession('l1', null));
    });
    expect(cap(NOW)).toEqual({ turnsLeft: 2, capResetsAt: null, workersRunning: 0 });
    store.tx(w => {
      for (const [i, id] of ['u1', 'u2', 'u3'].entries()) {
        startTurn(w, id, 'l1', [], NOW + i * MINUTE);
        w.endTurn(id, { outcome: 'ok', at: NOW + i * MINUTE });
      }
    });
    // Three in the hour with room for two: the second has to go as well.
    expect(cap(NOW + 3 * MINUTE)).toEqual({ turnsLeft: 0, capResetsAt: NOW + MINUTE + HOUR, workersRunning: 0 });
    expect(cap(NOW + MINUTE + HOUR)).toEqual({ turnsLeft: 1, capResetsAt: NOW + 2 * MINUTE + HOUR, workersRunning: 0 });
  });

  it('counts a dispatched task as a turn before it starts, so that slow preparation cannot lift the cap', () => {
    const store = seeded();
    const cap = () => input(store, NOW + MINUTE).projects.get('p1');
    store.tx(w => {
      w.updateProject('p1', { maxTurnsPerHour: 2 });
      w.createTask(newTask('t1'));
      w.createSession(newSession('s1', 't1'));
      w.createSession(newSession('l1', null));
      startTurn(w, 'u1', 'l1');
      w.endTurn('u1', { outcome: 'ok', at: NOW });
    });
    expect(cap()).toEqual({ turnsLeft: 1, capResetsAt: NOW + HOUR, workersRunning: 0 });
    store.tx(w => move(w, 't1', 'running'));
    expect(cap()).toEqual({ turnsLeft: 0, capResetsAt: NOW + HOUR, workersRunning: 1 });
    // Started: the same turn, counted once.
    store.tx(w => startTurn(w, 'u2', 's1', [], NOW + MINUTE));
    expect(cap()).toEqual({ turnsLeft: 0, capResetsAt: NOW + HOUR, workersRunning: 1 });
  });

  it('forgets the account of an open session once it is removed', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('s1', 't1'));
      w.removeAccount('a1', NOW);
    });
    expect(candidate(store, 't1')).toMatchObject({ boundAccountId: null, bindings: [] });
  });
});

describe('snapshots', () => {
  const busy = () => {
    const store = seeded();
    store.tx(w => {
      w.createProject(newProject('p2'));
      w.createTask(newTask('t1'));
      w.createTask(newTask('t2'));
      w.createTask(newTask('t3', { dependsOn: ['t1'] }));
      w.createSession(newSession('l0', null, { createdAt: NOW - 1 }));
      w.updateSession('l0', { endedAt: NOW, archivedAt: NOW });
      w.createSession(newSession('l1', null));
      w.createSession(newSession('s1', 't1'));
      w.updateSession('s1', { tokenHash: 'secret-hash', endedAt: NOW });
      startTurn(w, 'u1', 'l1');
      w.createQuestion({ id: 'q1', projectId: 'p1', sessionId: 'l1', turnId: 'u1', audience: 'owner', askedBy: 'lead', body: '?', options: [], createdAt: NOW });
      w.createQuestion({ id: 'q2', projectId: 'p1', sessionId: 'l1', turnId: 'u1', audience: 'lead', askedBy: 'task:t1', body: '?', options: [], createdAt: NOW });
      w.createHold(newHold('h1', { taskId: 't3' }));
      w.createApproval({ id: 'ap1', projectId: 'p1', turnId: 'u1', taskId: null, title: 'x', detail: { kind: 'file_change', files: [] }, createdAt: NOW });
      for (const [id, sha] of [['g1', SHA], ['g2', SHA2]] as const) {
        w.startGateRun({ id, taskId: 't1', phase: 'verify', gate: 'test', sha, configHash: 'c', logPath: 'secret.log', startedAt: NOW });
      }
      w.updateTask('t1', { headSha: SHA2, worktree: 'C:/trees/t1' }, NOW);
      move(w, 't1', 'merged');
      move(w, 't2', 'closed');
      say(w, 'm1', { recipient: 'task:t3' });
      say(w, 'm2', { sender: 'lead', recipient: 'owner', sessionId: 'l1' });
    });
    return store;
  };

  it('contains one project completely', () => {
    const store = busy();
    const snapshot = projectSnapshotSchema.parse(store.read.snapshot('p1', NOW));
    expect(snapshot).toEqual(store.read.snapshot('p1', NOW));
    expect(snapshot).toMatchObject({ epoch: store.epoch, seq: store.read.latestSeq(), leadSessionId: 'l1', project: { progress: { merged: 1, total: 2 } } });
    expect(snapshot.tasks.map(t => t.id)).toEqual(['t1', 't2', 't3']);
    expect(snapshot.sessions.map(s => s.id)).toEqual(['l1', 's1']);
    expect(snapshot.questions.map(q => q.id)).toEqual(['q1', 'q2']);
    expect(snapshot.gateRuns.map(run => run.id)).toEqual(['g2']);
    expect(snapshot.queuedMessages.map(m => m.id)).toEqual(['m1']);
    expect(snapshot.roles.map(role => [role.name, role.title])).toEqual([['lead', 'Manager'], ['coder', 'Coder']]);
    expect(snapshot).toMatchObject({ rules: '', brain: { state: 'never' }, project: { copyFiles: [] } });
    // Its owner sees where a worker works, in its chat.
    expect(snapshot.tasks.map(task => task.worktree)).toEqual(['C:/trees/t1', null, null]);
    expect(JSON.stringify(snapshot)).not.toMatch(/secret|homes/);
    expect(store.read.snapshot('nope', NOW)).toBeNull();
  });

  it('gives an overview of what is open in all projects', () => {
    const store = busy();
    const overview = overviewSchema.parse(store.read.overview(NOW));
    expect(overview).toEqual(store.read.overview(NOW));
    expect(overview.projects.map(p => p.id)).toEqual(['p1', 'p2']);
    expect(overview.tasks.map(t => t.id)).toEqual(['t3']);
    expect(overview.sessions.map(s => s.id)).toEqual(['l1']);
    expect(overview.questions.map(q => q.id)).toEqual(['q1']);
    expect(overview.approvals.map(a => a.id)).toEqual(['ap1']);
    expect(overview.holds.map(h => h.id)).toEqual(['h1']);
    expect(overview.accounts).toHaveLength(1);
    expect(JSON.stringify(overview)).not.toMatch(/secret|homes/);
    store.tx(w => w.archiveProject('p1', NOW));
    expect(store.read.overview(NOW)).toMatchObject({ projects: [{ id: 'p2' }], sessions: [], holds: [], approvals: [], questions: [] });
  });

  it('gives details of a task, and views that events accept', () => {
    const store = busy();
    const detail = taskDetailSchema.parse(store.read.taskDetail('t3'));
    expect(detail).toEqual(store.read.taskDetail('t3'));
    expect(detail.messages.map(m => m.id)).toEqual(['m1']);
    expect(store.read.taskDetail('t1')?.sessions.map(s => s.id)).toEqual(['s1']);
    expect(store.read.taskDetail('nope')).toBeNull();
    for (const task of store.read.overview(NOW).tasks) expect(eventSchemas['task.updated'].parse({ task })).toEqual({ task });
  });

  it('stays quick with a long history', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null));
      for (let t = 0; t < 200; t++) {
        begin(w, `u${t}`, 'l1');
        for (let i = 0; i < 100; i++) text(w, 'l1', `u${t}`, 'b', 'word ');
        w.endTurn(`u${t}`, { outcome: 'ok', costUsd: 0.01, at: NOW });
      }
      for (let i = 0; i < 500; i++) w.createTask(newTask(`t${i}`, { dependsOn: i > 0 ? [`t${i - 1}`] : [] }));
    });
    const time = (run: () => unknown): number => {
      // Its own processor time, so that a busy computer can't fail this.
      const start = process.cpuUsage();
      run();
      const { user, system } = process.cpuUsage(start);
      return (user + system) / 1000;
    };
    // Generous, for slow machines: a query without its index takes many times this.
    expect(time(() => store.read.timeline('l1', { limit: 50 }))).toBeLessThan(250);
    expect(time(() => store.read.schedulerInput(NOW, machine))).toBeLessThan(250);
    expect(time(() => store.read.snapshot('p1', NOW))).toBeLessThan(250);
  });
});
