import { approval, hold, question, task } from '../../testing/fixtures';
import { ownerNeed } from '../ownerNeed';

const nothing = { approvals: [], questions: [], holds: [] };
const merge = approval({ taskId: 't1', detail: { kind: 'merge', headSha: 'abc1234', recommendation: null } });

describe('ownerNeed', () => {
  it('should be nothing for a task that goes on by itself', () => {
    expect(ownerNeed(task({ state: 'running' }), nothing)).toBeNull();
    expect(ownerNeed(task({ state: 'review' }), nothing)).toBeNull();
  });

  it.each([
    ['a task that gave up', task({ state: 'needs_owner' }), nothing, 'failed'],
    ['a question to the owner', task(), { ...nothing, questions: [question()] }, 'question'],
    ['a command to allow', task({ state: 'running' }), { ...nothing, approvals: [approval({ taskId: 't1' })] }, 'approval'],
    ['a merge to approve', task({ state: 'review' }), { ...nothing, approvals: [merge] }, 'merge'],
    ['changes in the way of a merge', task({ state: 'merging' }), { ...nothing, holds: [hold({ kind: 'base_blocked', taskId: 't1' })] }, 'blocked'],
  ])('should name %s', (_, row, views, kind) => {
    expect(ownerNeed(row, views)?.kind).toBe(kind);
  });

  it('should be nothing while the Manager decides about a command', () => {
    const running = task({ state: 'running' });
    expect(ownerNeed(running, { ...nothing, approvals: [approval({ taskId: 't1', lead: { did: 'asked', reason: null } })] })).toBeNull();
    expect(ownerNeed(running, { ...nothing, approvals: [approval({ taskId: 't1', lead: { did: 'no_answer', reason: null } })] })?.kind).toBe('approval');
  });

  it('should be to close what a role that reports to the owner finished without a change', () => {
    const finished = task({ state: 'review', reportsToOwner: true });
    expect(ownerNeed(finished, nothing)).toEqual({ kind: 'close' });
    expect(ownerNeed({ ...finished, headSha: 'abc1234' }, nothing)).toBeNull();
    expect(ownerNeed({ ...finished, reportsToOwner: false }, nothing)).toBeNull();
    // The same when the owner chose to review it.
    expect(ownerNeed({ ...finished, reportsToOwner: false, leadReviews: false }, nothing)).toEqual({ kind: 'close' });
    const report = { ...finished, kind: 'report' as const };
    expect(ownerNeed(report, nothing)).toEqual({ kind: 'close' });
    expect(ownerNeed({ ...report, reportsToOwner: false }, nothing)).toBeNull();
    expect(ownerNeed({ ...report, state: 'accepted' }, nothing)).toBeNull();
  });

  it("should be a merge that was declined, for roles that the Manager can't follow up", () => {
    const declined = task({ state: 'review', headSha: 'abc1234', lastError: 'The merge was declined', reportsToOwner: true });
    expect(ownerNeed(declined, nothing)).toEqual({ kind: 'declined' });
    expect(ownerNeed({ ...declined, reportsToOwner: false }, nothing)).toBeNull();
    expect(ownerNeed(declined, { ...nothing, approvals: [merge] })?.kind).toBe('merge');
  });

  it('should be nothing for a merge that the app tries again by itself', () => {
    const later = hold({ kind: 'base_blocked', taskId: 't1', expiresAt: 1 });
    expect(ownerNeed(task({ state: 'merging' }), { ...nothing, holds: [later] })).toBeNull();
  });

  it("should leave out what is another task's, the Manager's, or answered", () => {
    const views = {
      approvals: [approval({ taskId: 't2' })],
      questions: [question({ taskIds: ['t2'] }), question({ audience: 'lead' }), question({ answer: 'SQLite' })],
      holds: [hold({ taskId: 't1' })],
    };
    expect(ownerNeed(task(), views)).toBeNull();
  });

  it('should be nothing once the task is over, even with a question left', () => {
    expect(ownerNeed(task({ state: 'cancelled' }), { ...nothing, questions: [question()] })).toBeNull();
    expect(ownerNeed(task({ state: 'closed' }), { ...nothing, questions: [question()] })).toBeNull();
  });
});
