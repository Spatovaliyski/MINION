import type { AccountView } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { account, overview, system, T0 } from '../../../testing/fixtures';

const reading = (label: string, usedPct: number | null, resetsAt: number | null = null) => ({ label, model: null, minutes: 10_080, usedPct, resetsAt, observedAt: T0, source: 'test' });
const accounts = [
  account({ readings: [reading('5h', 20), reading('weekly', 84)] }),
  account({ id: 'a2', alias: 'Claude Home', provider: 'claude', readings: [] }),
];
// A page whose side panel starts closed, so the side bar says it in short.
const open = () => openApp('/projects/p1/board', { 'GET /api/overview': overview({ accounts }), 'GET /api/system': system() });
const summary = () => screen.getByTitle('workspace.open_workstation');

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('WorkstationSummary', () => {
  it('should show the computer, the workers and the 5-hour limit of each account', async () => {
    await open();

    expect(summary().textContent).toContain('LYCCE');
    expect(summary().textContent).toContain('rail.workers');
    expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: 'Codex Work' }).value).toBe(20);
    // Unknown usage is never drawn as nothing used.
    expect(screen.queryByRole('progressbar', { name: 'Claude Home' })).toBeNull();
    expect(screen.getByRole('img', { name: 'usage.unknown' })).toBeTruthy();
  });

  it('should show how busy the computer is', async () => {
    await open();

    for (const name of ['rail.cpu', 'rail.memory', 'rail.workers']) expect(summary().textContent).toContain(name);
  });

  const soon = () => Date.now() + 90 * 60_000;
  const openWith = (readings: AccountView['readings']) =>
    openApp('/projects/p1/board', { 'GET /api/overview': overview({ accounts: [account({ readings })] }), 'GET /api/system': system() });
  const bar = () => screen.queryByRole<HTMLProgressElement>('progressbar', { name: 'Codex Work' });

  it('should show the 5-hour limit in the bar and the week with its reset below, whatever a single model has used', async () => {
    await openWith([reading('weekly', 45, soon()), reading('5h', 14, soon()), { ...reading('weekly-fable', 99, soon()), model: 'fable' }]);

    expect(bar()!.value).toBe(14);
    expect(summary().textContent).toContain('rail.week: rail.percentrail.and_resets');
    expect(summary().textContent).not.toContain('fable');
  });

  it.each([
    [69, ''],
    [69.9, ''],
    [70, 'high'],
    [89, 'high'],
    [90, 'full'],
    [100, 'full'],
  ])('should colour only the percentage of a week that is used to %d %%', async (used, tone) => {
    await openWith([reading('5h', 14, soon()), reading('weekly', used, soon())]);
    const line = within(summary()).getByText(/^rail\.week/);

    expect(within(line).getByText('rail.percent').className).toMatch(tone ? new RegExp(tone) : /^$/);
    expect(line.className).not.toMatch(/high|full/);
  });

  it('should leave out the week when only the 5-hour limit is known', async () => {
    await openWith([reading('5h', 30, soon())]);

    expect(bar()!.value).toBe(30);
    expect(summary().textContent).not.toMatch(/rail\.week|and_resets/);
  });

  it('should show only the named line, and no bar, for an account without a 5-hour limit', async () => {
    await openWith([reading('weekly', 45)]);

    expect(bar()).toBeNull();
    expect(screen.queryByRole('img', { name: 'usage.unknown' })).toBeNull();
    expect(summary().textContent).toContain('rail.week: rail.percent');
    // Without a time nothing is said about one.
    expect(summary().textContent).not.toMatch(/and_resets|\?/);
  });

  it('should name another limit where it is the only one', async () => {
    await openWith([reading('monthly', 45, soon())]);

    expect(bar()).toBeNull();
    expect(summary().textContent).toContain('monthly: rail.percent');
  });

  it.each([
    ['both', [reading('5h', 30, 1), reading('weekly', 84, 1)]],
    ['the only one', [reading('weekly', 84, 1)]],
  ])('should say that nobody knows once the limits have started again: %s', async (_, readings) => {
    await openWith(readings);

    expect(bar()).toBeNull();
    expect(screen.getByRole('img', { name: 'usage.unknown' })).toBeTruthy();
    expect(summary().textContent).not.toContain('rail.week');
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

    expect(screen.getByRole('radio', { name: 'sidePanel.workstation' })).toHaveProperty('checked', true);
    expect(screen.queryByTitle('workspace.open_workstation')).toBeNull();
  });

  it('should say all of it in its name where the side bar has room for an icon only', async () => {
    window.localStorage.setItem('minion.sidebar-hidden', 'true');
    await openApp('/projects/p1/board', {
      'GET /api/overview': overview({ accounts: [...accounts, account({ id: 'a3', alias: 'Codex Home', status: 'signed_out' })] }),
      'GET /api/system': system(),
    });
    const small = screen.getByRole('button', { name: /workspace\.open_workstation/ });

    expect(small.title).toMatch(/LYCCE: rail\.cpu .*rail\.workers/);
    expect(small.title).toContain('Codex Work: rail.percent');
    expect(small.title).toContain('Claude Home: usage.unknown');
    expect(small.title).toContain('rail.status.signed_out');
    fireEvent.click(small);
    await settle();

    expect(screen.getByRole('radio', { name: 'sidePanel.workstation' })).toHaveProperty('checked', true);
  });

  it('should still show the fullest window and when the 5-hour limit starts again in the small side bar', async () => {
    window.localStorage.setItem('minion.sidebar-hidden', 'true');
    await openWith([{ ...reading('5h', 20, soon()), minutes: 300 }, reading('weekly', 84)]);
    const small = screen.getByRole('button', { name: /workspace\.open_workstation/ });

    expect(small.querySelector('progress')!.value).toBe(84);
    expect(small.title).toContain('rail.short_used');
  });

  it('should not repeat the 5-hour percentage in the small side bar when its bar shows it already', async () => {
    window.localStorage.setItem('minion.sidebar-hidden', 'true');
    await openWith([{ ...reading('5h', 30, soon()), minutes: 300 }]);
    const small = screen.getByRole('button', { name: /workspace\.open_workstation/ });

    expect(small.title).toContain('rail.short_reset');
    expect(small.title).not.toContain('rail.short_used');
  });

  it('should say nothing in the small side bar about a 5-hour reset that has passed', async () => {
    window.localStorage.setItem('minion.sidebar-hidden', 'true');
    await openWith([{ ...reading('5h', 30, 1), minutes: 300 }]);
    const small = screen.getByRole('button', { name: /workspace\.open_workstation/ });

    expect(small.title).toContain('Codex Work: usage.unknown');
    expect(small.title).not.toMatch(/rail\.short_(reset|used)/);
  });

  it('should say that the PC is away instead of who works', async () => {
    const { daemon } = await open();

    act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));

    expect(summary().textContent).toContain('connection.connecting');
    expect(summary().textContent).not.toContain('rail.workers');
  });
});
