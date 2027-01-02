import type { TaskView } from '@orc/contracts';
import { approval, gateRun, project, session, snapshot, T0, task } from '../../testing/fixtures';
import { DONE_SHOWN_MS, planOf, STEPS_SHOWN } from '../plan';

const NOW = T0 + 10 * DONE_SHOWN_MS;
const goal = (id: string, o: Partial<TaskView> = {}) => task({ id, goalId: 'g1', ...o });
const plan = (tasks: TaskView[], o: Parameters<typeof snapshot>[0] = {}) => planOf({ ...snapshot({ project: project({ goalId: 'g1' }), tasks, ...o }), delivered: [] }, NOW);
const ids = ({ steps }: ReturnType<typeof plan>) => steps.map(step => step.task.id);

const atWork = session({
  id: 's-work',
  taskId: 'work',
  runningTurn: { id: 'n1', startedAt: T0 },
  todo: { turnId: 'n1', steps: [{ text: 'Read', state: 'done' }, { text: 'Write the form', state: 'doing' }] },
});

describe('planOf', () => {
  it('should have what needs the owner first, then what goes on, what has just ended and what comes next', () => {
    const result = plan(
      [
        goal('next'),
        goal('ended', { state: 'merged', stateSince: NOW - 1000 }),
        goal('old', { state: 'merged', stateSince: T0 }),
        goal('review', { state: 'review', headSha: 'abc1234' }),
        goal('check', { state: 'verifying' }),
        goal('work', { state: 'running', sessionId: 's-work' }),
        goal('stopped', { state: 'needs_owner', lastError: 'It gave up' }),
        goal('merge', { state: 'merging' }),
      ],
      { approvals: [approval({ taskId: 'merge' })], gateRuns: [gateRun({ taskId: 'check', gate: 'test-app' })], sessions: [atWork] },
    );

    expect(ids(result)).toEqual(['stopped', 'merge', 'check', 'work', 'ended', 'review']);
    expect(result.steps.map(({ status }) => status)).toEqual(['failed', 'needs_you', 'checking', 'working', 'done', 'review']);
    expect(result.steps[0]!.lines).toEqual([{ text: 'It gave up' }]);
    expect(result.steps[2]).toMatchObject({ movement: 'checking', lines: [{ key: 'plan.step.checking_now', values: { name: 'test-app' } }], since: T0 });
    expect(result.steps[3]).toMatchObject({ lines: [{ key: 'todo.line', values: { place: '2', total: '2', step: 'Write the form' } }] });
    expect(result).toMatchObject({ more: 1, done: 2, total: 8, waiting: 2 });
  });

  it('should leave out what is in the backlog or was taken off the board', () => {
    const result = plan([goal('next'), goal('parked', { backlog: true }), goal('cleared', { state: 'merged', stateSince: NOW, clearedAt: NOW })]);
    expect(ids(result)).toEqual(['next']);
    expect(result).toMatchObject({ total: 1, done: 0 });
  });

  it('should say what a task waits for, without a time', () => {
    const wait = [{ code: 'dependency' as const, text: 'Waits for "Prices"', until: null }];
    expect(plan([goal('a', { wait })]).steps[0]).toMatchObject({ movement: null, since: null, lines: [{ text: 'Waits for "Prices"' }] });
  });

  it('should leave out other goals, but not what else goes on or has ended since', () => {
    const tasks = [
      goal('new', { createdAt: T0 + 100 }),
      task({ id: 'before', goalId: 'g0', state: 'merged', stateSince: T0 + 50 }),
      task({ id: 'owners', state: 'running' }),
      task({ id: 'since', state: 'accepted', stateSince: T0 + 200 }),
    ];
    const result = plan(tasks);
    expect(ids(result)).toEqual(['owners', 'new']);
    expect(result).toMatchObject({ done: 1, total: 3 });
  });

  it('should be over with the next goal', () => {
    const tasks = [goal('a', { state: 'merged' })];
    expect(plan(tasks)).toMatchObject({ steps: [], done: 1, total: 1 });
    expect(plan(tasks, { project: project({ goalId: 'g2' }) }).total).toBe(0);
  });

  it('should count neither closed nor cancelled tasks', () => {
    expect(plan([goal('a', { state: 'closed' }), goal('b', { state: 'cancelled' }), goal('c')])).toMatchObject({ done: 0, total: 1, waiting: 1 });
  });

  it('should stay short with many tasks', () => {
    const result = plan(Array.from({ length: 20 }, (_, index) => goal(`t${index}`, { createdAt: T0 + index })));
    expect(result.steps).toHaveLength(STEPS_SHOWN);
    expect(result.more).toBe(20 - STEPS_SHOWN);
  });
});
