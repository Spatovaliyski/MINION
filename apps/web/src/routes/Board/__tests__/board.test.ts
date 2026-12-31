import { approval, question, T0, task } from '../../../testing/fixtures';
import { toBoard } from '../board';

const none = { approvals: [], questions: [], holds: [] };
const ids = (tasks: { id: string }[]) => tasks.map(row => row.id);

describe('toBoard', () => {
  it('should put each task where the owner looks for it', () => {
    const states = ['ready', 'running', 'verifying', 'merging', 'review', 'merged', 'needs_owner', 'cancelled', 'closed'] as const;
    const { columns, cancelled } = toBoard({ ...none, tasks: states.map(state => task({ id: state, state })) });

    expect(ids(columns.waiting)).toEqual(['ready']);
    expect(ids(columns.working)).toEqual(['running']);
    expect(ids(columns.checking)).toEqual(['verifying', 'merging']);
    expect(ids(columns.review)).toEqual(['review']);
    expect(ids(columns.done)).toEqual(['merged', 'closed']);
    expect(ids(columns.needs_you)).toEqual(['needs_owner']);
    expect(ids(cancelled)).toEqual(['cancelled']);
  });

  it('should move a task that waits for the owner out of its own column', () => {
    const { columns } = toBoard({
      tasks: [task({ id: 't1' }), task({ id: 't2', state: 'running' })],
      questions: [question({ taskIds: ['t1'] })],
      approvals: [approval({ taskId: 't2' })],
      holds: [],
    });
    expect(ids(columns.needs_you)).toEqual(['t1', 't2']);
    expect(columns.waiting).toEqual([]);
    expect(columns.working).toEqual([]);
  });

  it('should list waiting tasks in the order they start and finished ones newest first', () => {
    const { columns } = toBoard({
      ...none,
      tasks: [
        task({ id: 'later', createdAt: T0 + 1 }),
        task({ id: 'first', createdAt: T0 }),
        task({ id: 'urgent', createdAt: T0 + 2, priority: 1 }),
        task({ id: 'old', state: 'merged', updatedAt: T0 }),
        task({ id: 'new', state: 'merged', updatedAt: T0 + 5 }),
      ],
    });
    expect(ids(columns.waiting)).toEqual(['urgent', 'first', 'later']);
    expect(ids(columns.done)).toEqual(['new', 'old']);
  });
});
