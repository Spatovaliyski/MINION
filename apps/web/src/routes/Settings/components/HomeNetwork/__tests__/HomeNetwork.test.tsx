import type { DeviceView, HomeNetwork } from '@orc/contracts';
import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith } from '../../../../../testing/daemon';
import { system, T0 } from '../../../../../testing/fixtures';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const certificate = { sha1: 'AA:BB:CC', sha256: 'DD:EE:FF', expiresAt: T0 };
const state = (o: Partial<HomeNetwork> = {}): HomeNetwork => ({ state: 'off', addresses: [], port: 4337, uncovered: [], note: null, certificate: null, ...o });
const on = state({ state: 'on', addresses: ['https://my-pc.local:4337', 'https://192.168.1.20:4337'], certificate });
const device = (o: Partial<DeviceView> = {}): DeviceView => ({ id: 'd1', name: 'Edge, Windows', kind: 'local', createdAt: T0, lastSeenAt: T0, revokedAt: null, ...o });
const laptop = device({ id: 'd2', name: 'Chrome, Windows', kind: 'remote' });

const open = (home: HomeNetwork, answers: Record<string, unknown> = {}, local = true) =>
  openApp('/settings/home-network', {
    'GET /api/auth/me': { device: local ? device() : laptop, local },
    'GET /api/home-network': home,
    'GET /api/devices': { devices: [device()] },
    ...answers,
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const calls = (daemon: Awaited<ReturnType<typeof open>>['daemon']) => daemon.changes().map(({ call }) => call);

describe('HomeNetwork', () => {
  it('should be off at first, and show the addresses and the fingerprint once it is on', async () => {
    const { daemon } = await open(state(), { 'POST /api/home-network': on });
    // The state is the hint of the row with the button, not a line of its own.
    const hint = screen.getByText('homeNetwork.off_hint');
    expect(hint.getAttribute('role')).toBe('status');
    expect(hint.parentElement!.parentElement!.textContent).toContain('homeNetwork.access');
    expect(screen.queryByText('homeNetwork.add.title')).toBeNull();

    await press('homeNetwork.turn_on');

    expect(calls(daemon)).toEqual(['POST /api/home-network']);
    expect(screen.getByText('https://my-pc.local:4337')).toBeTruthy();
    expect(screen.getByText('AA BB CC')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'homeNetwork.add.save' }).getAttribute('href')).toBe('/minion.cer');
    expect(screen.getByText(/-LocalPort 4337 -RemoteAddress LocalSubnet -Profile Private/)).toBeTruthy();
  });

  it('should turn it off again', async () => {
    const { daemon } = await open(on, { 'DELETE /api/home-network': state({ certificate }) });

    await press('homeNetwork.turn_off');

    expect(calls(daemon)).toEqual(['DELETE /api/home-network']);
    expect(screen.queryByText('https://my-pc.local:4337')).toBeNull();
    expect(screen.queryByText('homeNetwork.add.title')).toBeNull();
  });

  it('should say why it failed, and let the owner try again or give up', async () => {
    await open(state({ state: 'failed', note: 'Port 4337 is taken' }), { 'POST /api/home-network': on });
    expect(screen.getByText(/Port 4337 is taken/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'homeNetwork.turn_off' })).toBeTruthy();

    await press('homeNetwork.again');

    expect(screen.getByText('https://my-pc.local:4337')).toBeTruthy();
  });

  it('should ask before a new certificate, which locks out every other PC', async () => {
    const { daemon } = await open({ ...on, uncovered: ['192.168.1.30'] }, { 'POST /api/home-network/certificate': { ...on, certificate: { ...certificate, sha1: '11:22:33' } } });
    expect(screen.getByText('homeNetwork.uncovered')).toBeTruthy();

    await press('homeNetwork.renew');
    expect(screen.getByText('homeNetwork.renew_question')).toBeTruthy();
    expect(calls(daemon)).toEqual([]);
    await press('homeNetwork.renew');

    expect(calls(daemon)).toEqual(['POST /api/home-network/certificate']);
    expect(screen.getByText('11 22 33')).toBeTruthy();
    expect(screen.queryByText('homeNetwork.renew_question')).toBeNull();
  });

  it('should show a code to type, and say which PC used it', async () => {
    const { daemon } = await open(on, { 'POST /api/home-network/pairing': () => ({ code: 'ABCD-2345', expiresAt: Date.now() + 300_000 }), 'DELETE /api/home-network/pairing': { ok: true } });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    await press('homeNetwork.add.show');
    expect(screen.getByText('ABCD-2345')).toBeTruthy();
    daemon.answers['GET /api/devices'] = { devices: [device(), laptop] };
    await settle(2500);

    expect(screen.queryByText('ABCD-2345')).toBeNull();
    expect(screen.getByText('homeNetwork.add.added')).toBeTruthy();
    expect(screen.getByText('Chrome, Windows')).toBeTruthy();
  });

  it('should ask for a new certificate when the old one leads nowhere', async () => {
    const { daemon } = await open(state({ state: 'needs_certificate' }), { 'POST /api/home-network/certificate': on });
    expect(screen.getByText('homeNetwork.needs_certificate')).toBeTruthy();
    expect(screen.queryByText('homeNetwork.add.title')).toBeNull();

    await press('homeNetwork.renew');
    await press('homeNetwork.renew');

    expect(calls(daemon)).toEqual(['POST /api/home-network/certificate']);
    expect(screen.getByText('https://my-pc.local:4337')).toBeTruthy();
  });

  it('should promise a lasting address only for a name', async () => {
    await open({ ...on, addresses: ['https://192.168.1.20:4337'] });
    expect(screen.queryByText(/homeNetwork.open_at_name/)).toBeNull();
  });

  it('should follow what happens without it, and give the firewall advice before it is on', async () => {
    const { daemon } = await open(state({ state: 'opening' }));
    expect(screen.getByText('homeNetwork.opening')).toBeTruthy();
    expect(screen.getByText('homeNetwork.trouble.title_windows')).toBeTruthy();

    daemon.answers['GET /api/home-network'] = on;

    expect(await screen.findByText('https://my-pc.local:4337', {}, { timeout: 3000 })).toBeTruthy();
  });

  it.each([
    ['windows', true],
    ['macos', false],
  ] as const)('should say how to let it through on the system that runs MINION: %s', async (name, isWindows) => {
    // The browser may be anywhere, and doesn't count.
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(isWindows ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    await open(on, { 'GET /api/system': system({ system: name }) });

    for (const key of ['title_windows', 'network', 'firewall', 'ask']) expect(screen.queryAllByText(`homeNetwork.trouble.${key}`)).toHaveLength(isWindows ? 1 : 0);
    expect(screen.queryAllByText(/New-NetFirewallRule/)).toHaveLength(isWindows ? 1 : 0);
    for (const key of ['title', 'mac']) expect(screen.queryAllByText(`homeNetwork.trouble.${key}`)).toHaveLength(isWindows ? 0 : 1);
    // True on both.
    for (const key of ['awake', 'away', 'servers']) expect(screen.getByText(`homeNetwork.trouble.${key}`)).toBeTruthy();
  });

  it('should name the steps of no system while it is not known which one runs MINION', async () => {
    await open(on, { 'GET /api/system': failWith('unavailable') });

    for (const key of ['title_windows', 'network', 'firewall', 'ask', 'mac']) expect(screen.queryByText(`homeNetwork.trouble.${key}`)).toBeNull();
    for (const key of ['title', 'awake']) expect(screen.getByText(`homeNetwork.trouble.${key}`)).toBeTruthy();
  });

  it('should withdraw only its own code when the page is left', async () => {
    const { daemon, router } = await open(on, { 'POST /api/home-network/pairing': () => ({ code: 'ABCD-2345', expiresAt: Date.now() + 300_000 }), 'DELETE /api/home-network/pairing': { ok: true } });
    await press('homeNetwork.add.show');

    await act(() => router.navigate('/settings'));
    await settle();

    expect(calls(daemon)).toEqual(['POST /api/home-network/pairing', 'DELETE /api/home-network/pairing']);
  });

  it('should offer nothing to change on another device', async () => {
    await open(on, {}, false);

    expect(screen.getByText('homeNetwork.only_pc')).toBeTruthy();
    for (const name of ['homeNetwork.turn_off', 'homeNetwork.renew', 'homeNetwork.add.show']) expect(screen.queryByRole('button', { name })).toBeNull();
  });
});
