import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';
import { account, overview, system, T0 } from '../../../testing/fixtures';
import { accountStatus } from 'utils/accounts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('accountStatus', () => {
  it.each([
    [{}, 'ready'],
    [{ status: 'expired', enabled: false }, 'expired'],
    [{ status: 'signing_in' }, 'signing_in'],
    [{ status: 'signed_out' }, 'signed_out'],
    [{ enabled: false, limitedUntil: T0 + 1 }, 'paused'],
    [{ limitedUntil: T0 + 1 }, 'limited'],
    [{ limitedUntil: T0 - 1 }, 'ready'],
    [{ sandbox: 'needs_setup' }, 'needs_setup'],
    [{ blocked: [{ model: null, reason: 'x' }] as { model: null; reason: string }[] }, 'blocked'],
  ] as const)('should pick what matters most (%#)', (change, key) => {
    expect(accountStatus(account(change), T0).key).toBe(`rail.status.${key}`);
  });
});

describe('WorkstationRail', () => {
  beforeEach(() => window.localStorage.setItem('minion.side-panel', 'workstation'));
  afterEach(() => window.localStorage.clear());

  it('should show the computer and a card for each account', async () => {
    const accounts = [account(), account({ id: 'a2', alias: 'Claude Home', provider: 'claude', readings: [], status: 'expired' })];
    await openApp('/', { 'GET /api/overview': overview({ accounts }), 'GET /api/system': system({ ramFree: 16 * 1024 ** 3 }) });

    expect(screen.getAllByText('LYCCE').length).toBeGreaterThan(0);
    expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: 'rail.cpu' }).value).toBe(5);
    expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: 'rail.memory' }).value).toBe(75);
    expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: 'rail.window.weekly' }).value).toBe(39);
    // Only the first one leads, and unknown usage is said instead of drawn as 0.
    expect(screen.getByText('rail.provider.codex · Pro')).toBeTruthy();
    expect(screen.getByText('rail.manager')).toBeTruthy();
    expect(screen.getByText('rail.provider.claude · Pro')).toBeTruthy();
    expect(screen.getByText('usage.unknown')).toBeTruthy();
    expect(screen.getAllByText('rail.status.expired').length).toBeGreaterThan(0);
  });

  it('should refresh every account even when one fails', async () => {
    const accounts = [account(), account({ id: 'a2', alias: 'Other' })];
    const { daemon } = await openApp('/', {
      'GET /api/overview': overview({ accounts }),
      'POST /api/accounts/a1/refresh': failWith('internal'),
      'POST /api/accounts/a2/refresh': accounts[1],
    });

    fireEvent.click(screen.getByRole('button', { name: 'rail.refresh' }));
    await settle();

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/accounts/a1/refresh', 'POST /api/accounts/a2/refresh']);
    expect(screen.getByText('errors.code.internal')).toBeTruthy();
  });
});
