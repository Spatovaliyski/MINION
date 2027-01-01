import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';
import { setup } from '../../../testing/fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

const unpair = async () => {
  fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'settings.sign_out' }));
  await settle();
  const dialog = screen.queryByRole('dialog');
  if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: 'settings.sign_out' }));
  await settle();
};

describe('Settings', () => {
  it('should unpair this device and leave the app', async () => {
    const { daemon, router } = await openApp('/settings/computer', { 'POST /api/auth/sign-out': { ok: true } });

    await unpair();

    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/auth/sign-out' }]);
    expect(router.state.location.pathname).toBe('/pair');
  });

  it('should stay when unpairing failed', async () => {
    const { router } = await openApp('/settings/computer', { 'POST /api/auth/sign-out': failWith('internal') });

    await unpair();

    expect(router.state.location.pathname).toBe('/settings/computer');
    expect(screen.getByText('errors.code.internal')).toBeTruthy();
  });
});

const general = { workerSlots: null, leadSlots: 2, sessionAffinityMinutes: 30, keepAwake: true, diskLimitGb: 20 };
const settings = { general, machine: { programs: { git: null, claude: null, codex: null, tailscale: null }, allowedHosts: [], worktreesDir: null, phoneAccess: false } };

describe('Settings sections', () => {
  // Goes with LINK_ENABLED, when linking computers is ready for the owner.
  it('should show nothing of linked computers while they are switched off', async () => {
    const { router, daemon } = await openApp('/settings', { 'GET /api/settings': settings });
    expect(screen.queryByRole('link', { name: 'linked.title' })).toBeNull();

    await act(() => router.navigate('/settings/linked-computers'));
    await settle();
    expect(screen.getByText('common.not_found')).toBeTruthy();
    expect(daemon.calls.filter(({ call }) => call.includes('/api/link'))).toEqual([]);
  });

  it('should give each section its own address', async () => {
    const { router } = await openApp('/settings', { 'GET /api/settings': settings });

    fireEvent.click(screen.getByRole('link', { name: 'accounts.title' }));
    await settle();
    expect(router.state.location.pathname).toBe('/settings/accounts');

    fireEvent.click(screen.getByRole('link', { name: 'settings.phone' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'phone.title' })).toBeTruthy();
  });

  it('should save how much runs at once as soon as it is chosen', async () => {
    const { daemon } = await openApp('/settings', {
      'GET /api/settings': settings,
      'PATCH /api/settings': { ...settings, general: { ...general, workerSlots: 4 } },
    });

    fireEvent.change(screen.getByLabelText('settings.workers'), { target: { value: '4' } });
    await settle();
    fireEvent.click(screen.getByRole('switch', { name: 'settings.keep_awake' }));
    await settle();

    expect(daemon.changes().map(({ body }) => body)).toEqual([{ workerSlots: 4 }, { keepAwake: false }]);
    expect(screen.getByLabelText<HTMLSelectElement>('settings.workers').value).toBe('4');
  });

  it('should describe the choices with the words beside them', async () => {
    await openApp('/settings', { 'GET /api/settings': settings });
    const description = (label: string) => document.getElementById(screen.getByLabelText(label).getAttribute('aria-describedby')!)!.textContent;

    expect(description('settings.workers')).toMatch(/^settings\.workers_hint/);
    expect(description('settings.managers')).toBe('settings.managers_hint');
  });

  it('should mark a demo on every screen', async () => {
    await openApp('/settings/phone', { 'GET /api/setup': setup({ demo: true }) });

    expect(screen.getByText('accounts.demo')).toBeTruthy();
  });
});
