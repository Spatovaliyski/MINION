import { approval, task } from '../../testing/fixtures';
import { progressStatuses } from '../progress';

const none = { approvals: [], questions: [], holds: [] };

describe('progressStatuses', () => {
  it('should count the finished ones from the project and list the open ones', () => {
    const tasks = [task({ id: 'm', state: 'merged' }), task({ id: 'r', state: 'running' }), task({ id: 'c', state: 'cancelled' }), task({ id: 'w' })];
    expect(progressStatuses(tasks, none, 2)).toEqual(['done', 'done', 'working', 'waiting']);
  });

  it('should show a task that waits for the owner as that', () => {
    const views = { ...none, approvals: [approval({ taskId: 't1' })] };
    expect(progressStatuses([task({ id: 't1', state: 'running' })], views, 0)).toEqual(['needs_you']);
  });
});
