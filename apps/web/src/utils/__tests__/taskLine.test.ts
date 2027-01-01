import type { GateRunView, SystemView } from '@orc/contracts';
import { approval, hold, project, T0, task } from '../../testing/fixtures';
import { cardLines, taskLine, waitOf } from '../taskLine';

const run = (o: Partial<GateRunView> = {}): GateRunView => ({
  id: 'g1',
  taskId: 't1',
  phase: 'verify',
  gate: 'test',
  sha: 'abc1234',
  configHash: 'h',
  status: 'running',
  exitCode: null,
  startedAt: T0,
  endedAt: null,
  ...o,
});
const machine = (inUse: number, o: Partial<SystemView> = {}) =>
  ({ slots: { lead: { total: 1, inUse: 0 }, worker: { total: 2, inUse } }, resourceBlock: null, ...o }) as SystemView;
const nothing = { project: project(), tasks: [], gateRuns: [], holds: [], approvals: [] };
const verifying = task({ state: 'verifying' });
const merging = task({ state: 'merging' });

describe('waitOf', () => {
  it('should be nothing while a check runs, whatever else is full', () => {
    const views = { ...nothing, gateRuns: [run()] };
    expect(waitOf(verifying, views, machine(2), T0)).toEqual([]);
    expect(taskLine(verifying, null, views, machine(2), T0)).toEqual([{ key: 'board.line.checking_now', values: { name: 'test' } }]);
  });

  it('should say that every slot is in use, or what the computer lacks', () => {
    expect(waitOf(verifying, nothing, machine(2), T0)).toEqual([{ key: 'board.wait.slot', values: { total: '2' } }]);
    const block = { code: 'resources' as const, text: 'Less than 2 GB of memory is free', until: null };
    expect(waitOf(verifying, nothing, machine(0, { resourceBlock: block }), T0)).toEqual([{ text: block.text }]);
    expect(waitOf(verifying, nothing, machine(1), T0)).toEqual([]);
  });

  it('should prefer what the daemon says to the numbers of the computer', () => {
    const wait = [{ code: 'slots' as const, text: 'The last free worker slot goes to an agent first', until: null }];
    expect(waitOf({ ...verifying, wait }, nothing, machine(1), T0)).toEqual([{ text: wait[0]!.text }]);
    expect(waitOf({ ...verifying, wait }, { ...nothing, gateRuns: [run()] }, machine(1), T0)).toEqual([]);
  });

  it('should say how many tasks are checked together, and that the others join the next round', () => {
    const [a, b, c, late] = [
      task({ id: 'a', title: 'A', state: 'merging', stackBaseSha: 'main', stackSha: 's1', stackTopSha: 's3' }),
      task({ id: 'b', title: 'B', state: 'merging', stackBaseSha: 's1', stackSha: 's2', stackTopSha: 's3' }),
      task({ id: 'c', title: 'C', state: 'merging', stackBaseSha: 's2', stackSha: 's3', stackTopSha: 's3' }),
      task({ id: 'late', state: 'merging' }),
    ] as const;
    const views = { ...nothing, tasks: [a, b, c, late], gateRuns: [run({ taskId: 'c', phase: 'merge', sha: 's3' })] };
    for (const one of [a, b, c]) expect(taskLine(one, null, views, machine(2), T0)).toEqual([{ key: 'board.line.merging_with', values: { name: 'test', count: '2' } }]);
    expect(taskLine(late, null, views, null, T0)).toEqual([{ key: 'board.wait.turn_many', values: { count: '3' } }]);

    // After a failure, only the lower part is checked again.
    const part = { ...views, gateRuns: [run({ taskId: 'b', phase: 'merge', sha: 's2' })] };
    expect(taskLine(a, null, part, null, T0)).toEqual([{ key: 'board.line.merging_with_one', values: { name: 'test', count: '1' } }]);
    expect(taskLine(c, null, part, null, T0)).toEqual([{ key: 'board.wait.turn_many', values: { count: '2' } }]);

    // Before the first check, all of them wait for the same.
    const wait = [{ code: 'slots' as const, text: 'All worker slots are in use', until: null }];
    const waiting = { ...views, gateRuns: [], tasks: [a, b, { ...c, wait }, late] };
    expect(waitOf(a, waiting, null, T0)).toEqual([{ text: wait[0]!.text }]);
    expect(waitOf(late, waiting, null, T0)).toEqual([{ key: 'board.wait.turn_many', values: { count: '3' } }]);
  });

  it('should say that a gate which has started waits for another one, for all that are checked with it', () => {
    const wait = [{ code: 'queue' as const, text: 'Waits for an exclusive gate', until: null }];
    expect(waitOf({ ...verifying, wait }, { ...nothing, gateRuns: [run()] }, null, T0)).toEqual([{ text: wait[0]!.text }]);
    const a = task({ id: 'a', state: 'merging', stackBaseSha: 'main', stackSha: 's1', stackTopSha: 's2' });
    const b = task({ id: 'b', state: 'merging', stackBaseSha: 's1', stackSha: 's2', stackTopSha: 's2', wait });
    const views = { ...nothing, tasks: [a, b], gateRuns: [run({ taskId: 'b', phase: 'merge', sha: 's2' })] };
    for (const one of [a, b]) expect(waitOf(one, views, null, T0)).toEqual([{ text: wait[0]!.text }]);
  });

  it('should say that a merge waits for the approval, and when a check is tried again', () => {
    const asked = approval({ taskId: 't1', detail: { kind: 'merge', headSha: 'abc1234', recommendation: null } });
    expect(waitOf(merging, { ...nothing, approvals: [asked] }, null, T0)).toEqual([{ key: 'board.wait.approval' }]);
    const wait = [{ code: 'backoff' as const, text: 'The check broke off', until: null }];
    expect(taskLine({ ...verifying, wait }, null, nothing, machine(2), T0)).toEqual([{ text: 'The check broke off' }]);
  });

  it('should name the task that merges first', () => {
    const other = task({ id: 't2', title: 'Prices', state: 'merging' });
    const turn = [{ key: 'board.wait.turn', values: { title: 'Prices' } }];
    const checked = { ...nothing, tasks: [merging, other], gateRuns: [run({ taskId: 't2', phase: 'merge' })] };
    expect(waitOf(merging, checked, null, T0)).toEqual(turn);
    expect(waitOf(merging, { ...nothing, tasks: [merging, { ...other, mergeSha: 'def5678' }] }, null, T0)).toEqual(turn);
    // Its own merge has begun, so the other one is behind it.
    expect(waitOf({ ...merging, mergeSha: 'abc1234' }, { ...nothing, tasks: [other] }, null, T0)).toEqual([]);
    expect(waitOf(merging, { ...checked, gateRuns: [], holds: [hold({ taskId: 't2' })] }, null, T0)).toEqual([]);
    expect(waitOf(merging, { ...nothing, tasks: [{ ...other, mergeSha: 'def5678' }], approvals: [approval({ taskId: 't2' })] }, null, T0)).toEqual([]);
  });

  it("should give the reason of a pause, but not of a question that doesn't keep a check", () => {
    expect(waitOf(verifying, { ...nothing, holds: [hold({ kind: 'owner_testing', expiresAt: null })] }, null, T0)).toEqual([{ key: 'board.wait.owner_testing' }]);
    const asked = { ...nothing, holds: [hold({ kind: 'lead_question', taskId: 't1' })] };
    expect(waitOf(verifying, asked, null, T0)).toEqual([]);
    expect(waitOf(merging, asked, null, T0)).toEqual([{ key: 'board.wait.lead_question' }]);
  });

  it('should say why the Manager does not look at a result yet', () => {
    const wait = { code: 'turn_cap' as const, text: 'Next turn 11:35PM', until: null };
    const review = task({ state: 'review' });
    expect(waitOf(review, nothing, null, T0)).toEqual([]);
    expect(waitOf(review, { ...nothing, project: project({ leadWait: [wait] }) }, null, T0)).toEqual([{ key: 'board.wait.manager', values: { reason: wait.text } }]);
    expect(waitOf(review, { ...nothing, project: project({ leadPausedReason: 'Three errors' }) }, null, T0)).toEqual([
      { key: 'board.wait.manager_paused', values: { reason: 'Three errors' } },
    ]);
  });

  it('should say that the owner declined the merge, whatever the Manager waits for', () => {
    const declined = task({ state: 'review', lastError: 'The merge was declined' });
    const views = { ...nothing, project: project({ leadPausedReason: 'Three errors' }) };
    expect(taskLine(declined, null, views, null, T0)).toEqual([{ key: 'board.wait.declined' }]);
  });

  it('should repeat what the daemon says about a merge that it tries again', () => {
    const views = { ...nothing, holds: [hold({ kind: 'base_blocked', taskId: 't1', reason: 'main has moved 3 times', expiresAt: T0 + 1 })] };
    expect(waitOf(merging, views, null, T0)).toEqual([{ text: 'main has moved 3 times' }]);
  });
});

describe('cardLines', () => {
  it('should leave out a line that only repeats the state, and keep what says more', () => {
    const lines = [{ key: 'board.line.working' }, { key: 'board.line.cancelled' }, { key: 'board.line.review' }, { text: 'Writes the form' }];
    expect(cardLines(lines)).toEqual([{ key: 'board.line.review' }, { text: 'Writes the form' }]);
  });
});
