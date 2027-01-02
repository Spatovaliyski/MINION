import { approval, hold, task } from '../../../../../testing/fixtures';
import { actionsFor } from '../actions';

const merging = task({ state: 'merging', mergeSha: 'def5678' });

describe('actionsFor', () => {
  it('should offer for a result in review only what can end it', () => {
    const last = (o: Parameters<typeof task>[0]) => actionsFor(task({ state: 'review', ...o }), null).at(-1);
    expect(last({ headSha: 'abc1234' })).toBe('approve');
    expect(last({ headSha: null })).toBe('close');
    // It has no commit either, but it is read and accepted.
    expect(last({ kind: 'report', headSha: null })).toBe('accept');
    expect(actionsFor(task({ kind: 'report', state: 'accepted' }), null)).toEqual([]);
  });

  it('should let the owner decide about a merge that asks in the middle', () => {
    expect(actionsFor(merging, { kind: 'merge', approval: approval() })).toEqual(['changes', 'approve']);
  });

  it('should offer another try only while something keeps the merge', () => {
    expect(actionsFor(merging, null)).toEqual([]);
    expect(actionsFor(merging, null, true)).toEqual(['merge_again']);
    expect(actionsFor(merging, { kind: 'blocked', hold: hold() }, true)).toEqual(['merge_again']);
  });

  it('should move only what has not begun into the backlog, and out of it', () => {
    expect(actionsFor(task({ state: 'ready' }), null)).toEqual(['cancel', 'to_backlog']);
    expect(actionsFor(task({ state: 'ready', backlog: true }), null)).toEqual(['cancel', 'from_backlog']);
    expect(actionsFor(task({ state: 'running' }), null)).toEqual(['cancel']);
  });

  it('should take back a merge once', () => {
    expect(actionsFor(task({ state: 'merged' }), null)).toEqual(['take_back']);
    expect(actionsFor(task({ state: 'merged' }), null, false, true)).toEqual([]);
  });
});
