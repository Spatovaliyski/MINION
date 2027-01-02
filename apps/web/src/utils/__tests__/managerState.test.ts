import { approval, hold, overview, project, session, T0, task } from '../../testing/fixtures';
import { managerState, needsCount } from '../managerState';

const reason = { code: 'slots' as const, text: 'Waits for a free place', until: null };

describe('managerState', () => {
  it.each([
    ['working', { sessions: [session({ runningTurn: { id: 'x', startedAt: T0 } })] }],
    ['paused', { projects: [project({ leadPausedReason: 'Too many turns' })] }],
    ['waiting', { projects: [project({ leadWait: [reason] })] }],
    ['busy', { tasks: [task({ state: 'running' })] }],
    ['busy', { tasks: [task({ state: 'verifying' })] }],
    ['busy', { tasks: [task({ state: 'merging' })] }],
    ['idle', { tasks: [task()] }],
    // The owner's move, not that of the app.
    ['idle', { tasks: [task({ state: 'merging' })], approvals: [approval({ taskId: 't1' })] }],
    ['idle', {}],
    ['none', { sessions: [] }],
  ])('should be %s', (kind, change) => {
    expect(managerState(overview(change as Parameters<typeof overview>[0]), 'p1').kind).toBe(kind);
  });

  it('should not take a conversation with another role for the Manager', () => {
    const asked = session({ id: 's2', role: 'tests', runningTurn: { id: 'x', startedAt: T0 } });
    expect(managerState(overview({ sessions: [asked] }), 'p1').kind).toBe('none');
    expect(managerState(overview({ sessions: [asked, session()] }), 'p1').kind).toBe('idle');
  });

  it('should not wait for a worker that reports to the owner', () => {
    expect(managerState(overview({ tasks: [task({ state: 'running', reportsToOwner: true })] }), 'p1').kind).toBe('idle');
  });

  it('should not mix up projects', () => {
    const data = overview({ projects: [project(), project({ id: 'p2' })], sessions: [session({ projectId: 'p2', runningTurn: { id: 'x', startedAt: T0 } })] });
    expect(managerState(data, 'p1').kind).toBe('none');
  });
});

describe('needsCount', () => {
  it("should count what waits for the owner in this project, but not the owner's own pause", () => {
    const data = overview({ approvals: [approval(), approval({ id: 'ap2', projectId: 'p2' })], holds: [hold()], tasks: [task({ state: 'needs_owner' })] });
    expect(needsCount(data, 'p1')).toBe(2);
  });
});
