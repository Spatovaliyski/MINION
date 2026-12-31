import { project, session, task } from '../../testing/fixtures';
import { sessionPlace } from '../sessionPlace';

const shop = project({ rootPath: 'C:/code/shop' });
const worker = session({ taskId: 't1' });

describe('sessionPlace', () => {
  it('should be the worktree and the branch of a worker', () => {
    expect(sessionPlace(shop, worker, task({ branch: 'orc/x', worktree: 'C:/trees/x' }))).toEqual({ branch: 'orc/x', folder: 'C:/trees/x' });
  });

  it('should be the project folder for a report and for a chat without a task', () => {
    expect(sessionPlace(shop, worker, task({ kind: 'report' }))).toEqual({ branch: null, folder: 'C:/code/shop' });
    expect(sessionPlace(shop, session(), undefined)).toEqual({ branch: null, folder: 'C:/code/shop' });
    expect(sessionPlace(shop, undefined, undefined)).toEqual({ branch: null, folder: 'C:/code/shop' });
  });

  it('should be unknown for a worker whose folder or task is gone', () => {
    expect(sessionPlace(shop, worker, task({ branch: 'orc/x' }))).toEqual({ branch: 'orc/x', folder: null });
    expect(sessionPlace(shop, worker, undefined)).toEqual({ branch: null, folder: null });
  });
});
