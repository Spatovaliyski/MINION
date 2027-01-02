import { LINK_LOAD_MS } from '@orc/contracts';
import { act, screen } from '@testing-library/react';
import { openApp } from '../../testing/app';
import { linked, load, machine, offer, overview, snapshot, task } from '../../testing/fixtures';
import { installLayout } from '../../testing/layout';
import { settle } from '../../testing/app';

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

describe('how busy the computers are', () => {
  const READ = 'GET /api/link';
  const withLoad = (cpuPct: number) => linked([machine({ offer: offer(), load: load({ cpuPct }) })]);
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
  });
  const wait = async () => {
    await act(() => vi.advanceTimersByTimeAsync(LINK_LOAD_MS));
    await settle();
  };

  it('should be read again and again while something shows it, and not otherwise', async () => {
    window.localStorage.setItem('minion.side-panel', 'workstation');
    const { daemon } = await openApp('/projects/p1', withLoad(10));
    const reads = () => daemon.calls.filter(({ call }) => call === READ).length;
    expect(screen.getByText('linked.rail.load')).toBeTruthy();

    const before = reads();
    await wait();
    expect(reads()).toBeGreaterThan(before);

    act(() => screen.getByRole('radio', { name: 'sidePanel.agents' }).click());
    const after = reads();
    await wait();
    expect(reads()).toBe(after);
  });
});
