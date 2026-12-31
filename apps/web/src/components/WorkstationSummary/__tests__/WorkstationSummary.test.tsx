import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { account, overview, system, T0 } from '../../../testing/fixtures';

const reading = (label: string, usedPct: number | null, resetsAt: number | null = null) => ({ label, model: null, minutes: 10_080, usedPct, resetsAt, observedAt: T0, source: 'test' });
const accounts = [
  account({ readings: [reading('5h', 20), reading('weekly', 84)] }),
  account({ id: 'a2', alias: 'Claude Home', provider: 'claude', readings: [] }),
];
// A page whose workstation column starts closed, so the side bar says it in short.
const open = () => openApp('/projects/p1/board', { 'GET /api/overview': overview({ accounts }), 'GET /api/system': system() });
const summary = () => screen.getByTitle('workspace.open_workstation');

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('WorkstationSummary', () => {
  it('should show the computer, the workers and the fullest window of each account', async () => {
    await open();

    expect(summary().textContent).toContain('LYCCE');
    expect(summary().textContent).toContain('rail.workers');
    expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: 'Codex Work' }).value).toBe(84);
    // Unknown usage is never drawn as nothing used.
    expect(screen.queryByRole('progressbar', { name: 'Claude Home' })).toBeNull();
    expect(screen.getByRole('img', { name: 'usage.unknown' })).toBeTruthy();
  });

  it('should say what pressing it does in its name', async () => {
    await open();

    expect(screen.getByRole('button', { name: /workspace\.open_workstation/ })).toBe(summary());
  });

  it.each([
    [{ enabled: false }, 'rail.status.paused'],
    [{ status: 'signed_out' as const }, 'rail.status.signed_out'],
    [{ limitedUntil: Number.MAX_SAFE_INTEGER / 2_000 }, 'rail.status.limited'],
  ])('should say why an account does not work: %j', async (change, word) => {
    await openApp('/projects/p1/board', { 'GET /api/overview': overview({ accounts: [account(change)] }), 'GET /api/system': system() });

    expect(within(summary()).getByTitle(word)).toBeTruthy();
  });

  it('should mark no account that is ready', async () => {
    await open();

    expect(within(summary()).queryByTitle(/rail\.status/)).toBeNull();
  });

  it('should open the column and make way for it', async () => {
    await open();

    fireEvent.click(summary());
    await settle();

    expect(screen.getByRole('complementary', { name: 'workspace.workstation' })).toBeTruthy();
    expect(screen.queryByTitle('workspace.open_workstation')).toBeNull();
  });

  it('should say all of it in its name where the side bar has room for an icon only', async () => {
    window.localStorage.setItem('minion.sidebar-hidden', 'true');
    await openApp('/projects/p1/board', {
      'GET /api/overview': overview({ accounts: [...accounts, account({ id: 'a3', alias: 'Codex Home', status: 'signed_out' })] }),
      'GET /api/system': system(),
    });
    const small = screen.getByRole('button', { name: /workspace\.open_workstation/ });

    expect(small.title).toMatch(/LYCCE: rail\.workers/);
    expect(small.title).toContain('Codex Work: rail.percent');
    expect(small.title).toContain('Claude Home: usage.unknown');
    expect(small.title).toContain('rail.status.signed_out');
    fireEvent.click(small);
    await settle();

    expect(screen.getByRole('complementary', { name: 'workspace.workstation' })).toBeTruthy();
  });

  it('should say that the PC is away instead of who works', async () => {
    const { daemon } = await open();

    act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));

    expect(summary().textContent).toContain('connection.connecting');
    expect(summary().textContent).not.toContain('rail.workers');
  });
});
