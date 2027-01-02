import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { installDesktop, installNotification } from '../../../../../testing/notifications';

const general = { workerSlots: null, leadSlots: 2, sessionAffinityMinutes: 30, keepAwake: true, diskLimitGb: 20, commandMinutes: 60 };
const SETTINGS = { 'GET /api/settings': { general, machine: { programs: { git: null, claude: null, codex: null, tailscale: null }, allowedHosts: [], worktreesDir: null, phoneAccess: false } } };

const toggle = () => screen.getByRole<HTMLInputElement>('switch', { name: 'notices.setting.label' });
const press = async () => {
  fireEvent.click(toggle());
  await settle();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Notifications', () => {
  it('should ask the browser only when the owner turns them on, and show one at once', async () => {
    const { shown, requestPermission } = installNotification({ permission: 'default' });
    await openApp('/settings', SETTINGS);
    expect(toggle().checked).toBe(false);
    expect(requestPermission).not.toHaveBeenCalled();

    await press();

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(toggle().checked).toBe(true);
    expect(shown.map(({ title }) => title)).toEqual(['notices.test_title']);

    await press();
    expect(toggle().checked).toBe(false);
  });

  it('should say when the browser blocks them', async () => {
    installNotification({ permission: 'default', answer: 'denied' });
    await openApp('/settings', SETTINGS);

    await press();

    expect([toggle().checked, toggle().disabled]).toEqual([false, true]);
    expect(screen.getByText('notices.setting.blocked')).toBeTruthy();
  });

  it('should say that a browser cannot show one, as Chrome on a phone', async () => {
    installNotification({ isBroken: true });
    await openApp('/settings', SETTINGS);

    await press();

    expect(screen.queryByRole('switch', { name: 'notices.setting.label' })).toBeNull();
    expect(screen.getByText('notices.setting.unsupported')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(window.localStorage.getItem('minion.notices')).toBe('off');
  });

  it('should say when the system does not show one of the desktop app', async () => {
    installDesktop({ isShown: false });
    window.localStorage.setItem('minion.notices', 'off');
    await openApp('/settings', SETTINGS);

    await press();

    expect(screen.getByRole('alert').textContent).toBe('notices.setting.failed');
  });

  it('should have no switch in a browser without notifications', async () => {
    vi.stubGlobal('Notification', undefined);
    await openApp('/settings', SETTINGS);

    expect(screen.queryByRole('switch', { name: 'notices.setting.label' })).toBeNull();
    expect(screen.getByText('notices.setting.unsupported')).toBeTruthy();
  });

  it('should be on in the desktop app, and can be turned off', async () => {
    const { notify } = installDesktop();
    await openApp('/settings', SETTINGS);
    expect(toggle().checked).toBe(true);

    await press();

    expect(toggle().checked).toBe(false);
    expect(window.localStorage.getItem('minion.notices')).toBe('off');
    expect(notify).not.toHaveBeenCalled();
  });
});
