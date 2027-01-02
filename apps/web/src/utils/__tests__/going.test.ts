import type { TFunction } from 'i18next';
import { approval, gateRun, hold, overview, question, session, T0, task } from '../../testing/fixtures';
import { goingOn, goingStatus, goingText, isStill, movementOf, movingSince } from '../going';

const running = task({ id: 'r', state: 'running', stateSince: T0 + 5 });
const verifying = task({ id: 'v', state: 'verifying', stateSince: T0 + 3 });
const merging = task({ id: 'm', state: 'merging', stateSince: T0 + 4 });
const t = ((key: string, { count }: { count: number }) => `${key}:${count}`) as unknown as TFunction;

describe('movementOf', () => {
  it('should be what is done to the task', () => {
    const views = overview({ tasks: [running, verifying, merging] });
    expect(views.tasks.map(row => movementOf(row, views))).toEqual(['working', 'checking', 'merging']);
  });

  it('should be nothing for what waits, whatever its state is called', () => {
    const still = (row: typeof running, change = {}) => expect(movementOf(row, overview({ tasks: [row], ...change }))).toBeNull();
    still(task());
    still(task({ state: 'review' }));
    still({ ...verifying, wait: [{ code: 'slots', text: 'All worker slots are in use', until: null }] });
    still(verifying, { holds: [hold({ kind: 'owner_testing' })] });
    still(merging, { approvals: [approval({ taskId: 'm' })] });
    still(running, { questions: [question({ taskIds: ['r'] })] });
  });

  it('should let a merge wait for its turn, but only for one of its own project', () => {
    const first = task({ id: 'f', state: 'merging', mergeSha: 'abc1234' });
    expect(movementOf(merging, overview({ tasks: [first, merging] }))).toBeNull();
    expect(movementOf(merging, overview({ tasks: [{ ...first, projectId: 'p2' }, merging], holds: [hold({ projectId: 'p2' })] }))).toBe('merging');
  });
});

describe('movingSince', () => {
  it('should not begin again with the next step, but after a stop', () => {
    const runs = [
      gateRun({ id: 'old', taskId: 'v', status: 'passed', startedAt: T0 }),
      gateRun({ id: 'a', taskId: 'v', status: 'passed', startedAt: T0 + 10 }),
      gateRun({ id: 'b', taskId: 'v', startedAt: T0 + 20 }),
    ];
    expect(movingSince(verifying, runs)).toBe(T0 + 10);
    expect(movingSince(verifying, [gateRun({ taskId: 'v', status: 'aborted', startedAt: T0 + 9 }), ...runs.slice(1)])).toBe(T0 + 10);
    expect(movingSince(verifying, [])).toBe(T0 + 3);
    expect(movingSince(merging, [gateRun({ taskId: 'm', phase: 'merge', startedAt: T0 + 30 })])).toBe(T0 + 30);
  });
});

describe('goingOn', () => {
  it('should name agents, checks and merges with the time of the longest', () => {
    const talk = session({ id: 's2', role: 'writer', runningTurn: { id: 'x', startedAt: T0 + 1 } });
    const going = goingOn(overview({ tasks: [running, verifying, merging, { ...running, id: 'x', projectId: 'p2' }], sessions: [talk] }), 'p1');

    expect(going).toEqual({ agents: 2, checks: 1, merges: 1, since: T0 + 1 });
    expect(goingText(going, t)).toBe('plan.going.agents:2, plan.going.checks:1, plan.going.merges:1');
    expect(goingStatus(going)).toBe('working');
  });

  it("should be still without any, also while the Manager has its own turn", () => {
    const going = goingOn(overview({ tasks: [task()], sessions: [session({ runningTurn: { id: 'x', startedAt: T0 } })] }), 'p1');
    expect(isStill(going)).toBe(true);
    expect(going.since).toBeNull();
  });

  it('should take the colour of a check or a merge that goes on alone', () => {
    expect(goingStatus(goingOn(overview({ tasks: [verifying, merging] }), 'p1'))).toBe('checking');
    expect(goingStatus(goingOn(overview({ tasks: [merging] }), 'p1'))).toBe('merging');
  });
});
