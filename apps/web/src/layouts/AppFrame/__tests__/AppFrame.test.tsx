import { screen, within } from '@testing-library/react';
import { openApp } from '../../../testing/app';
import { overview, project, session, snapshot, task } from '../../../testing/fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AppFrame', () => {
  it('should count in the top bar what is done and what is still open', async () => {
    const tasks = [task({ state: 'running', sessionId: 's2' }), task({ id: 't2', state: 'ready' }), task({ id: 't3', state: 'closed' })];
    const views = { project: project({ progress: { merged: 3, total: 5 } }), tasks };
    const { container } = await openApp('/projects/p1/board', {
      'GET /api/overview': overview({ projects: [views.project], tasks, sessions: [session()] }),
      'GET /api/projects/p1/snapshot': snapshot(views),
    });

    // One block for each task that counts: a closed one is neither done nor open.
    expect(container.querySelectorAll('header .block')).toHaveLength(5);
    const tabs = within(screen.getByRole('navigation', { name: 'workspace.sections' }));
    expect(tabs.getByRole('link', { name: /board\.nav/ }).textContent).toBe('board.nav2');
  });
});
