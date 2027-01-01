import { screen } from '@testing-library/react';
import { openApp } from '../../testing/app';
import { handover, linked, machine, offer, overview, snapshot, task } from '../../testing/fixtures';
import { installLayout } from '../../testing/layout';

// LINK_ENABLED is not mocked here: these are the pages as long as the feature is off.
beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['/', '/projects/p1', '/projects/p1/board', '/projects/p1/board?task=t1', '/projects/p1/settings', '/settings/general'])(
  'should ask for nothing and show nothing of linked computers on %s while the feature is off',
  async path => {
    const tasks = [task({ state: 'running' })];
    const { daemon, container } = await openApp(path, {
      ...linked([machine({ offer: offer(), running: { there: 1, here: 1 } })], [handover({ direction: 'in' }), handover({ id: 'h2', state: 'copying' })]),
      'GET /api/overview': overview({ tasks }),
      'GET /api/projects/p1/snapshot': snapshot({ tasks }),
      'GET /api/projects/p1/config': { found: false, config: null, error: null },
      'GET /api/projects/p1/command-rules': { rules: [] },
    });

    expect(daemon.calls.filter(({ call }) => /\/api\/(link|handovers|machines)/.test(call))).toEqual([]);
    expect(container.ownerDocument.body.textContent).not.toMatch(/linked\.|mainComputer\.|MacBook|nav\.(main|helpers)|subtitle_helpers/);
    expect(screen.queryByTitle(/linked\.|facts\.machine/)).toBeNull();
  },
);
