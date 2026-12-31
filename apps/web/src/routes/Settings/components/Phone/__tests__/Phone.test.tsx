import type { DeviceView, PhoneAccess } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { T0 } from '../../../../../testing/fixtures';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const access = (o: Partial<PhoneAccess> = {}): PhoneAccess => ({ state: 'off', host: null, note: null, actionUrl: null, checkedAt: T0, ...o });
const on = access({ state: 'on', host: 'pc.example.ts.net' });
const device = (o: Partial<DeviceView> = {}): DeviceView => ({ id: 'd1', name: 'Edge, Windows', kind: 'local', createdAt: T0, lastSeenAt: T0, revokedAt: null, ...o });
const phone = device({ id: 'd2', name: 'Android phone', kind: 'remote' });
const URL = 'https://pc.example.ts.net/pair#code=abcdefghijklmnop1234';

const open = (answers: Record<string, unknown> = {}, local = true) =>
  openApp('/settings/phone', {
    'GET /api/auth/me': { device: local ? device() : phone, local },
    'GET /api/phone-access': access(),
    'GET /api/devices': { devices: [device()] },
    ...answers,
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const currentStep = () => screen.getByRole('list', { name: 'phone.steps' }).querySelector<HTMLElement>('[aria-current="step"]')!;

describe('Phone setup', () => {
  it('should offer to turn it on and then show the one thing that is missing', async () => {
    const { daemon } = await open({ 'POST /api/phone-access': access({ state: 'not_installed' }) });

    await press('phone.turn_on');

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/phone-access']);
    expect(within(currentStep()).getByText('phone.state.not_installed')).toBeTruthy();
    expect(within(currentStep()).getByRole('link', { name: 'phone.download' }).getAttribute('href')).toBe('https://tailscale.com/download');
    expect(within(currentStep()).getByRole('button', { name: 'phone.check' })).toBeTruthy();
  });

  it.each([
    ['signed_out', 'phone.step.sign_in', 1],
    ['needs_https', 'phone.step.https', 2],
    ['route_taken', 'phone.step.turn_on', 3],
    ['failed', 'phone.step.turn_on', 0],
  ] as const)('should put %s at its step', async (state, step, done) => {
    await open({ 'GET /api/phone-access': access({ state, actionUrl: 'https://login.tailscale.com/x', note: 'Port 443 is in use' }) });

    expect(within(currentStep()).getByText(step)).toBeTruthy();
    expect(within(currentStep()).getByRole('link').getAttribute('href')).toBe('https://login.tailscale.com/x');
    expect(within(currentStep()).getByText('Port 443 is in use')).toBeTruthy();
    expect(screen.queryAllByText('phone.done')).toHaveLength(done);
    // The daemon keeps trying while the wish is on, so it can always be taken back.
    expect(screen.getByRole('button', { name: 'phone.turn_off' })).toBeTruthy();
  });

  it('should show the address when on, and offer to turn it off', async () => {
    const { daemon } = await open({ 'GET /api/phone-access': on, 'DELETE /api/phone-access': access() });

    expect(screen.getByText('https://pc.example.ts.net')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'phone.steps' })).toBeNull();
    await press('phone.turn_off');

    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/phone-access']);
    expect(screen.queryByText('phone.add.title')).toBeNull();
  });
});

describe('Adding a phone', () => {
  const pairing = () => ({ code: 'abcdefghijklmnop1234', url: URL, expiresAt: Date.now() + 60_000 });
  const answers = { 'GET /api/phone-access': on, 'POST /api/pairing': pairing, 'DELETE /api/pairing': { ok: true } };

  it('should show a code for this address, and say which phone used it', async () => {
    const { daemon } = await open(answers);
    vi.useFakeTimers({ shouldAdvanceTime: true });

    await press('phone.add.show');
    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/pairing', body: { host: 'pc.example.ts.net' } }]);
    expect(screen.getByRole('img', { name: 'phone.add.qr' })).toBeTruthy();
    expect(screen.getByText(URL)).toBeTruthy();

    daemon.answers['GET /api/devices'] = { devices: [device(), phone] };
    await settle(2500);

    expect(screen.queryByRole('img', { name: 'phone.add.qr' })).toBeNull();
    expect(screen.queryByText(URL)).toBeNull();
    expect(screen.getByText('phone.add.added')).toBeTruthy();
    expect(screen.getByText('Android phone')).toBeTruthy();
  });

  it('should take an expired code off the screen and make a new one on demand', async () => {
    const { daemon } = await open({ ...answers, 'POST /api/pairing': () => ({ ...pairing(), expiresAt: Date.now() + 1000 }) });

    await press('phone.add.show');
    await settle(2200);
    expect(screen.getByText('phone.add.expired')).toBeTruthy();
    expect(screen.queryByText(URL)).toBeNull();
    await press('phone.add.again');

    expect(daemon.changes()).toHaveLength(2);
    expect(screen.getByRole('img', { name: 'phone.add.qr' })).toBeTruthy();
  });

  it('should still name a phone that scanned in the last moment', async () => {
    const { daemon } = await open({ ...answers, 'POST /api/pairing': () => ({ ...pairing(), expiresAt: Date.now() + 1000 }) });

    await press('phone.add.show');
    daemon.answers['GET /api/devices'] = { devices: [device(), phone] };
    await settle(1500);

    expect(screen.getByText('phone.add.added')).toBeTruthy();
    expect(screen.queryByText('phone.add.expired')).toBeNull();
  });

  it('should withdraw an unused code when the page is left', async () => {
    const { daemon, router } = await open(answers);
    await press('phone.add.show');

    await router.navigate('/settings/computer');
    await settle();

    expect(daemon.changes().at(-1)?.call).toBe('DELETE /api/pairing');
  });
});

describe('Devices', () => {
  it('should remove a phone only after asking', async () => {
    const { daemon } = await open({ 'GET /api/devices': { devices: [device(), phone] }, 'DELETE /api/devices/d2': { ok: true } });
    // Only the other device can be removed here.
    await press('phone.devices.remove_name');
    expect(daemon.changes()).toEqual([]);

    daemon.answers['GET /api/devices'] = { devices: [device(), { ...phone, revokedAt: T0 }] };
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'phone.devices.remove' }));
    await settle();

    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/devices/d2']);
    expect(screen.queryByText('Android phone')).toBeNull();
  });
});

describe('Phone settings on a phone', () => {
  it('should show its own state and leave the rest to the PC', async () => {
    await open({ 'GET /api/phone-access': on, 'GET /api/devices': { devices: [device(), phone] } }, false);

    expect(screen.getByText('https://pc.example.ts.net')).toBeTruthy();
    expect(screen.getByText('Android phone')).toBeTruthy();
    expect(screen.queryByText('Edge, Windows')).toBeNull();
    expect(screen.getByText('phone.only_pc')).toBeTruthy();
    expect(screen.queryByText('phone.add.title')).toBeNull();
    for (const name of ['phone.turn_off', 'phone.check', 'phone.devices.remove_name']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});
