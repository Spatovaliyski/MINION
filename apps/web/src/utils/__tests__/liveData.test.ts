import type { ProjectSnapshot, StoredEvent } from '@orc/contracts';
import { account, approval, event, hold, message, overview, project, question, session, snapshot, T0, task, textItem } from '../../testing/fixtures';
import { applyEvent, follows, type LiveData } from '../liveData';

const data = (o: { overview?: Parameters<typeof overview>[0]; project?: Partial<ProjectSnapshot> } = {}): LiveData => {
  const { seq, epoch: _e, ...value } = overview(o.overview);
  const { seq: projectSeq, epoch: _p, ...projectValue } = snapshot(o.project);
  return {
    overview: { seq, value },
    projects: { p1: { seq: projectSeq, value: { ...projectValue, delivered: [] } } },
    timelines: { s1: { seq: 10, value: { sessionId: 's1', items: [textItem(5)], nextBefore: null, incomplete: false } } },
    notes: {},
    signIns: {},
    pushNews: {},
    linkNews: 0,
  };
};
const run = (events: StoredEvent[], from = data()) => events.reduce(applyEvent, from);
const views = (state: LiveData) => state.overview!.value;
const details = (state: LiveData) => state.projects.p1!.value;

describe('follows', () => {
  it.each([
    [10, 9, 'duplicate'],
    [10, 10, 'duplicate'],
    [10, 11, 'next'],
    [10, 12, 'gap'],
  ])('should call seq %3$s after %1$s right', (cursor, seq, expected) => {
    expect(follows(cursor, seq)).toBe(expected);
  });
});

describe('applyEvent', () => {
  it('should notice news about linked computers, and no others', () => {
    expect(run([event(11, 'machine.unlinked', { machineId: 'm1' }), event(12, 'rules.updated', { projectId: 'p1', rules: '' })]).linkNews).toBe(11);
  });

  it('should keep the rules and the index state of a project current', () => {
    const status = { state: 'ready' as const, sha: 'a'.repeat(40), indexedAt: T0, error: null, problems: [] };

    const next = run([
      event(11, 'rules.updated', { projectId: 'p1', rules: 'Short texts' }),
      event(12, 'brain.updated', { projectId: 'p1', status }),
    ]);

    expect(details(next)).toMatchObject({ rules: 'Short texts', brain: status });
  });

  const piece = (seq: number) => event(seq, 'turn.text', { turnId: 'turn2', block: 'b', text: 'ab', final: false });

  it('should apply a repeated event only once', () => {
    const once = run([piece(11), piece(12)]);
    const twice = run([piece(11), piece(12), piece(11), piece(12)]);

    expect(once.timelines.s1!.value.items.at(-1)).toMatchObject({ text: 'abab' });
    expect(twice).toEqual(once);
  });

  it('should skip only the slices that already contain the event', () => {
    const later = data({ project: { seq: 20 } });

    const next = run([event(11, 'task.created', { task: task() })], later);

    expect(views(next).tasks).toHaveLength(1);
    expect(details(next).tasks).toHaveLength(0);
    expect(next.projects.p1!.seq).toBe(20);
  });

  it('should keep the overview object when only text arrives', () => {
    const before = data();
    const after = run([piece(11)], before);

    expect(views(after)).toBe(views(before));
    expect(after.overview!.seq).toBe(11);
  });

  it('should keep a finished task in the project and drop it from the overview', () => {
    const next = run([
      event(11, 'task.created', { task: task() }),
      event(12, 'task.state', { taskId: 't1', from: 'merging', to: 'merged', cause: 'merged', task: task({ state: 'merged' }) }),
    ]);

    expect(views(next).tasks).toEqual([]);
    expect(details(next).tasks).toMatchObject([{ state: 'merged' }]);
  });

  it('should drop a closed task from the overview like any finished one', () => {
    const next = run([
      event(11, 'task.created', { task: task() }),
      event(12, 'task.state', { taskId: 't1', from: 'review', to: 'closed', cause: 'closed', task: task({ state: 'closed' }) }),
    ]);

    expect(views(next).tasks).toEqual([]);
    expect(details(next).tasks).toMatchObject([{ state: 'closed' }]);
  });

  it('should follow the fields that change without an update event', () => {
    const wait = [{ code: 'quota' as const, text: 'Codex Work at 97%', until: null }];
    const next = run([
      event(11, 'task.created', { task: task() }),
      event(12, 'task.wait', { taskId: 't1', reasons: wait, until: T0 }),
      event(13, 'task.progress', { taskId: 't1', text: 'Halfway' }),
      event(14, 'lead.paused', { projectId: 'p1', reason: 'Three turns' }),
      event(15, 'lead.wait', { projectId: 'p1', reasons: wait, until: null }),
      event(16, 'quota.updated', { accountId: 'a1', readings: [], limitedUntil: T0 }),
      event(17, 'turn.started', { turnId: 'turn2', sessionId: 's1', taskId: null, accountId: 'a1', messageIds: [], setup: { model: 'opus', effort: 'high' } }),
    ]);

    for (const state of [views(next), details(next)]) {
      expect(state.tasks).toMatchObject([{ wait, waitUntil: T0, progressNote: 'Halfway' }]);
      expect(state.sessions).toMatchObject([{ runningTurn: { id: 'turn2', startedAt: T0 + 17_000 }, setup: { model: 'opus', effort: 'high' } }]);
    }
    expect(views(next).projects).toMatchObject([{ leadPausedReason: 'Three turns', leadWait: wait }]);
    expect(details(next).project).toMatchObject({ leadPausedReason: 'Three turns', leadWait: wait });
    expect(views(next).accounts).toMatchObject([{ readings: [], limitedUntil: T0 }]);

    const after = run([event(18, 'turn.ended', { turnId: 'turn2', sessionId: 's1', outcome: 'ok' }), event(19, 'lead.resumed', { projectId: 'p1' })], next);
    expect(views(after).sessions[0]!.runningTurn).toBeNull();
    expect(views(after).projects[0]!.leadPausedReason).toBeNull();
  });

  it('should list only open approvals, questions for the owner and active holds', () => {
    const open = run([
      event(11, 'approval.created', { approval: approval() }),
      event(12, 'question.created', { question: question() }),
      event(13, 'question.created', { question: question({ id: 'q2', audience: 'lead' }) }),
      event(14, 'hold.created', { hold: hold() }),
    ]);
    expect(views(open)).toMatchObject({ approvals: [{ id: 'ap1' }], questions: [{ id: 'q1' }], holds: [{ id: 'h1' }] });
    expect(details(open).questions.map(q => q.id)).toEqual(['q1', 'q2']);

    const closed = run(
      [
        event(15, 'approval.resolved', { approvalId: 'ap1', status: 'allowed' }),
        event(16, 'question.answered', { question: question({ answer: 'SQLite' }) }),
        event(17, 'hold.released', { holdId: 'h1', by: 'owner' }),
      ],
      open,
    );
    expect(views(closed)).toMatchObject({ approvals: [], questions: [], holds: [] });
  });

  it('should move a message out of the inbox and back when its turn fails', () => {
    const early = message({ sessionId: null });
    const queued = run([event(11, 'message.created', { message: early })]);
    expect(details(queued).queuedMessages).toHaveLength(1);

    const read = run([event(12, 'message.delivered', { messageIds: ['m1'], turnId: 'turn2' }, { sessionId: 's1' })], queued);
    expect(details(read).queuedMessages).toEqual([]);
    expect(read.timelines.s1!.value.items).toMatchObject([{ kind: 'message', message: { id: 'm1', deliveredTurn: 'turn2' } }, { kind: 'text' }]);

    const back = run([event(13, 'message.delivered', { messageIds: ['m1'], turnId: null })], read);
    expect(details(back).queuedMessages).toMatchObject([{ id: 'm1', deliveredTurn: null }]);
  });

  it('should show the changed text of a message that waits, in the inbox and in the transcript', () => {
    const waiting = message({ isEditable: true });
    const changed = run([event(11, 'message.created', { message: waiting }), event(12, 'message.updated', { message: { ...waiting, body: 'Changed' } })]);
    expect(details(changed).queuedMessages).toMatchObject([{ id: 'm1', body: 'Changed', isEditable: true }]);
    expect(changed.timelines.s1!.value.items).toContainEqual(expect.objectContaining({ kind: 'message', message: expect.objectContaining({ body: 'Changed' }) }));

    // Once a turn had it, it can't be changed any more, also when it comes back.
    const back = run([event(13, 'message.delivered', { messageIds: ['m1'], turnId: 'turn2' }, { sessionId: 's1' }), event(14, 'message.delivered', { messageIds: ['m1'], turnId: null })], changed);
    expect(details(back).queuedMessages).toMatchObject([{ body: 'Changed', isEditable: false }]);
    expect(back.timelines.s1!.value.items).toContainEqual(expect.objectContaining({ message: expect.objectContaining({ deliveredTurn: null, isEditable: false }) }));
  });

  it('should follow who reports to the owner in the tasks of these roles, and in no others', () => {
    const role = { projectId: 'p1', name: 'frontend', title: 'Frontend', access: 'write' as const, instructions: '', bindings: [], contacts: [], active: true };
    const tasks = [task(), task({ id: 't2', role: 'tests' })];
    const before = data({ overview: { tasks: [...tasks, task({ id: 't3', projectId: 'p2' })] }, project: { tasks } });
    const owners = (state: LiveData) => [views(state).tasks, details(state).tasks].map(list => list.filter(row => row.reportsToOwner).map(row => row.id));
    const change = (seq: number, reportsTo: 'lead' | 'owner') => event(seq, 'roles.updated', { projectId: 'p1', direct: null, roles: [{ ...role, reportsTo }] });

    const moved = run([change(11, 'owner')], before);
    expect(owners(moved)).toEqual([['t1'], ['t1']]);
    expect(owners(run([change(12, 'lead')], moved))).toEqual([[], []]);
  });

  it('should know the current lead session', () => {
    const ended = run([event(11, 'session.updated', { session: session({ endedAt: T0 }) })]);
    expect(details(ended).leadSessionId).toBeNull();
    expect(views(ended).sessions).toEqual([]);

    expect(details(run([event(12, 'session.created', { session: session({ id: 's2' }) })], ended)).leadSessionId).toBe('s2');
  });

  it('should drop gate runs that belong to an earlier commit', () => {
    const sha = (digit: string) => digit.repeat(40);
    const gate = { id: 'g1', taskId: 't1', phase: 'verify' as const, gate: 'test', sha: sha('a'), configHash: 'h', status: 'running' as const, exitCode: null, startedAt: T0, endedAt: null };
    const next = run([
      event(11, 'task.created', { task: task({ headSha: sha('a') }) }),
      event(12, 'gate.started', { run: gate }),
    ]);
    expect(details(next).gateRuns).toHaveLength(1);

    expect(details(run([event(13, 'task.updated', { task: task({ headSha: sha('b') }) })], next)).gateRuns).toEqual([]);
  });

  it('should add, change and remove projects and accounts', () => {
    const added = run([
      event(11, 'project.created', { project: project({ id: 'p2' }) }, { projectId: 'p2' }),
      event(12, 'account.updated', { account: account({ id: 'a2' }) }, { projectId: null }),
      event(13, 'account.removed', { accountId: 'a1' }, { projectId: null }),
    ]);
    expect(views(added).projects.map(p => p.id)).toEqual(['p1', 'p2']);
    expect(views(added).accounts.map(a => a.id)).toEqual(['a2']);

    const removed = run([event(14, 'project.removed', { projectId: 'p1' })], added);
    expect(views(removed)).toMatchObject({ projects: [{ id: 'p2' }], sessions: [] });
    expect(removed.projects).toEqual({});
  });
});
