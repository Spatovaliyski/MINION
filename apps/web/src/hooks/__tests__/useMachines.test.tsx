import { screen } from '@testing-library/react';
import { openApp } from '../../testing/app';
import { linked, overview, snapshot, task } from '../../testing/fixtures';
import { installLayout } from '../../testing/layout';

beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['/', '/projects/p1', '/projects/p1/board', '/projects/p1/board?task=t1', '/settings/general'])(
  'should show nothing of linked computers on %s while none is linked',
  async path => {
    const tasks = [task({ state: 'running' })];
    const { daemon, container } = await openApp(path, {
      ...linked([]),
      'GET /api/link': { link: { state: 'off', note: null }, machines: [], local: null },
      'GET /api/overview': overview({ tasks }),
      'GET /api/projects/p1/snapshot': snapshot({ tasks }),
    });

    expect(daemon.changes()).toEqual([]);
    // The entry in the list of the settings is the only one that is always there.
    const text = container.ownerDocument.body.textContent.replace('linked.title', '');
    expect(text).not.toMatch(/linked\.|mainComputer\.|subtitle_helpers/);
    expect(screen.queryByTitle(/linked\.|facts\.machine/)).toBeNull();
  },
);
