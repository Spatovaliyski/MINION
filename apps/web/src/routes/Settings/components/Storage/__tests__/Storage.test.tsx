import type { Settings, StorageView } from '@orc/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { settle } from '../../../../../testing/app';
import { failWith, installDaemon, type Answers } from '../../../../../testing/daemon';
import { Storage } from '..';

const GB = 1024 ** 3;

afterEach(() => {
  vi.unstubAllGlobals();
});

const view = (o: Partial<StorageView> = {}): StorageView => ({
  measuredAt: Date.UTC(2026, 0, 5, 1, 22),
  totalBytes: 12 * GB,
  limitBytes: 20 * GB,
  parts: [
    { kind: 'worktrees', bytes: 3 * GB },
    { kind: 'agent_temp', bytes: 8 * GB },
    { kind: 'accounts', bytes: GB },
    { kind: 'logs', bytes: 5 * 1024 ** 2 },
    { kind: 'database', bytes: 0 },
    { kind: 'other', bytes: 100 },
  ],
  lastCleanup: null,
  busy: false,
  ...o,
});

const settings = (diskLimitGb: number | null): Settings => ({
  general: { workerSlots: null, leadSlots: 2, sessionAffinityMinutes: 30, keepAwake: true, diskLimitGb, commandMinutes: 60 },
  machine: { programs: { git: null, claude: null, codex: null, tailscale: null }, allowedHosts: [], worktreesDir: null, phoneAccess: false, homeNetwork: false, link: false, linkSlots: 1 },
});

const open = async (answers: Answers = {}) => {
  const daemon = installDaemon({ 'GET /api/storage': view(), 'GET /api/settings': settings(20), ...answers });
  const rendered = render(
    <ToastProvider>
      <Storage />
    </ToastProvider>,
  );
  await settle();
  return { ...rendered, daemon };
};

// The toasts have a status region of their own.
const status = () => within(screen.getByRole('region', { name: 'storage.title' })).getByRole('status').textContent;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const rows = () => screen.getAllByRole('listitem').map(row => row.textContent);
const limit = () => screen.getByLabelText<HTMLInputElement>('storage.limit_label');
const saveLimit = async (value: string) => {
  fireEvent.change(limit(), { target: { value } });
  fireEvent.click(button('storage.save'));
  await settle();
};

describe('Storage', () => {
  it('should show the total, the limit and the kinds from largest to smallest', async () => {
    await open();

    const bar = screen.getByRole<HTMLProgressElement>('progressbar', { name: 'storage.bar' });
    expect([bar.value, bar.max]).toEqual([12 * GB, 20 * GB]);
    expect(rows()).toEqual([
      'storage.kind.agent_temp8.0 GB',
      'storage.kind.worktrees3.0 GB',
      'storage.kind.accounts1.0 GB',
      'storage.kind.logs5 MB',
      'storage.kind.otherunder 1 MB',
      'storage.kind.database0 MB',
    ]);
    expect(screen.getByText('storage.measured')).toBeTruthy();
    expect(screen.queryByText('storage.over')).toBeNull();
  });

  it('should have no bar without a limit', async () => {
    await open({ 'GET /api/storage': view({ limitBytes: null }), 'GET /api/settings': settings(null) });

    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('storage.used_no_limit')).toBeTruthy();
    expect(screen.queryByLabelText('storage.limit_label')).toBeNull();
  });

  it('should say when over the limit', async () => {
    await open({ 'GET /api/storage': view({ totalBytes: 25 * GB }) });

    expect(screen.getByText('storage.over')).toBeTruthy();
  });

  it('should wait for the first measurement', async () => {
    const { daemon } = await open({ 'GET /api/storage': view({ measuredAt: null, totalBytes: 0, parts: [], busy: true }) });

    expect(screen.getByText('storage.first')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(button('storage.clean').disabled).toBe(true);

    daemon.answers['GET /api/storage'] = view();
    await settle(2_100);
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('should offer to try again when it cannot be loaded', async () => {
    const { daemon } = await open({ 'GET /api/storage': failWith('internal') });
    expect(screen.getByText('storage.load_failed')).toBeTruthy();

    daemon.answers['GET /api/storage'] = view();
    fireEvent.click(button('storage.try_again'));
    await settle();

    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(screen.queryByText('storage.load_failed')).toBeNull();
  });

  it.each([
    [2 * GB, 'storage.freed'],
    [0, 'storage.freed_nothing'],
  ])('should clean up and say what %d freed bytes means', async (freedBytes, text) => {
    const { daemon } = await open({ 'POST /api/storage/clean': view({ totalBytes: 10 * GB, lastCleanup: { at: 1, freedBytes } }) });

    fireEvent.click(button('storage.clean'));
    await settle();

    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/storage/clean' }]);
    expect(status()).toBe(text);
  });

  it('should show that it is cleaning until the answer is there', async () => {
    let answer = (_: StorageView) => {};
    await open({ 'POST /api/storage/clean': () => new Promise<StorageView>(done => (answer = done)) });

    fireEvent.click(button('storage.clean'));
    await settle();
    expect(status()).toBe('storage.cleaning');
    expect(button('storage.clean').disabled).toBe(true);

    answer(view({ lastCleanup: { at: 1, freedBytes: 0 } }));
    await settle();
    expect(status()).toBe('storage.freed_nothing');
  });

  it('should save a new limit and measure against it', async () => {
    const { daemon } = await open({ 'PATCH /api/settings': settings(50) });
    expect(limit().value).toBe('20');

    daemon.answers['GET /api/storage'] = view({ limitBytes: 50 * GB });
    await saveLimit('50');

    expect(daemon.changes()).toMatchObject([{ call: 'PATCH /api/settings', body: { diskLimitGb: 50 } }]);
    expect(screen.getByRole<HTMLProgressElement>('progressbar').max).toBe(50 * GB);
  });

  it.each(['', '4', '2001', '7.5'])('should not save "%s" as a limit', async value => {
    const { daemon } = await open();

    await saveLimit(value);

    expect(daemon.changes()).toEqual([]);
    expect(screen.getByText('storage.limit_invalid')).toBeTruthy();
    expect(limit().getAttribute('aria-invalid')).toBe('true');
  });

  it('should switch the limit off and on', async () => {
    const { daemon } = await open({ 'PATCH /api/settings': settings(null) });
    const toggle = () => screen.getByRole('switch', { name: 'storage.limit_switch' });

    fireEvent.click(toggle());
    await settle();
    daemon.answers['PATCH /api/settings'] = settings(20);
    fireEvent.click(toggle());
    await settle();

    expect(daemon.changes().map(({ body }) => body)).toEqual([{ diskLimitGb: null }, { diskLimitGb: 20 }]);
    expect(limit().value).toBe('20');
  });
});
