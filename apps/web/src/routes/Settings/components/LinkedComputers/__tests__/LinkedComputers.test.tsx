import { DEFAULT_LENDING, type Finding, type LinkPairing, type LinkState, type MachineView, type Offer } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith } from '../../../../../testing/daemon';
import { installDialog } from '../../../../../testing/dialog';
import { account, event, load, machine, overview, system } from '../../../../../testing/fixtures';

beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const CODE = 'ABCD-2345-EFGH-6789';
const offer: Offer = { mode: 'checks', reports: false, roles: [], slots: 1, full: false, foreign: false, free: 1, lendsToOthers: false };
const lending = (o: Partial<MachineView['lending']> = {}) => ({ ...DEFAULT_LENDING, ...o });
const state = (machines: MachineView[] = [], o: Partial<LinkState> = {}): LinkState => ({ link: { state: 'on', note: null }, machines, local: null, ...o });
const off = state([], { link: { state: 'off', note: null } });
const settings = { general: {}, machine: { linkSlots: 2 } };
const until = () => Date.now() + 300_000;
const waiting = (): LinkPairing => ({ side: 'shows', step: { state: 'waiting', code: CODE, addresses: ['my-pc.local:4347', '192.168.1.20:4347'], expiresAt: until() } });
const connecting: LinkPairing = { side: 'types', step: { state: 'connecting' } };
const there = () => ({ name: 'MacBook', version: '0.4.0', expiresAt: until() });
const failed = (problem: string, o = {}) => ({ side: 'types', step: { state: 'failed', problem, ...o } }) as LinkPairing;
const nobody: Finding = { endsAt: null, machines: [] };

const open = (link: LinkState = state(), answers: Record<string, unknown> = {}, local = true) =>
  openApp('/settings/linked-computers', {
    'GET /api/auth/me': { device: { id: 'd1' }, local },
    'GET /api/link': link,
    'GET /api/link/pairing': { pairing: null },
    'GET /api/settings': settings,
    'POST /api/link/find': nobody,
    'DELETE /api/link/pairing': { ok: true },
    ...answers,
  });
type Opened = Awaited<ReturnType<typeof open>>['daemon'];
let seq = 10;
beforeEach(() => {
  seq = 10;
});
/** The daemon goes on by itself and says only that it has. */
const moveOn = async (daemon: Opened, pairing: LinkPairing | null) => {
  daemon.answers['GET /api/link/pairing'] = { pairing };
  act(() => daemon.sendEvents(event(++seq, 'link.pairing', {})));
  await settle();
};
const press = async (name: string, within_: Pick<typeof screen, 'getByRole'> = screen) => {
  fireEvent.click(within_.getByRole('button', { name }));
  await settle();
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodies = (daemon: Opened, call: string) => daemon.changes().flatMap(change => (change.call === call ? [change.body] : []));
const dialog = () => within(screen.getByRole('dialog'));

describe('LinkedComputers', () => {
  it('should be off at first, and offer to link once it is on', async () => {
    await open(off, { 'POST /api/link': state() });
    expect(screen.getByText('linked.access.off')).toBeTruthy();
    expect(screen.queryByText('linked.add.title')).toBeNull();

    await press('linked.access.turn_on');

    expect(screen.getByRole('button', { name: 'linked.add.show' })).toBeTruthy();
    expect(screen.queryByText('linked.list.title', { selector: 'h2' })).toBeNull();
  });

  it('should show what a connected computer has and how busy it is, whoever lends, and nothing old of one that is away', async () => {
    await open(state([machine({ load: load() }), machine({ id: 'm2', name: 'Mini' }), machine({ id: 'm3', name: 'Old', state: 'offline', load: load() })]));

    const [busy, ...others] = screen.getAllByRole('group', { name: 'linked.load.title' });
    expect(others).toEqual([]);
    expect(within(busy!).getByText('Apple M2, linked.load.cores')).toBeTruthy();
    const valueOf = (name: string) => within(busy!).getByRole<HTMLProgressElement>('progressbar', { name }).value;
    expect(['processor', 'memory', 'disk', 'workers'].map(name => valueOf(`linked.load.${name}`))).toEqual([12, 75, 80, 33]);
  });

  it('should only show how things stand on another device', async () => {
    await open(state([machine()]), {}, false);

    expect(screen.getByText('linked.only_pc')).toBeTruthy();
    expect(screen.getByText('MacBook')).toBeTruthy();
    for (const name of ['linked.access.turn_off', 'linked.add.show', 'linked.unlink.name', 'linked.list.change_name']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('should ask before a new key, which ends every link', async () => {
    const { daemon } = await open(state([machine()]), { 'POST /api/link/identity': state() });

    await press('linked.key.renew');
    expect(daemon.changes()).toEqual([]);
    await press('linked.key.renew', dialog());

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/link/identity']);
    expect(screen.queryByText('MacBook')).toBeNull();
  });

  it.each([
    ['a copy that waits here', { reason: 'copy' }, 'linked.key.copy'],
    ['a project that moves', undefined, 'linked.key.moving'],
  ])('should say that no new key was made because of %s', async (_, details, text) => {
    await open(state([machine()]), { 'POST /api/link/identity': failWith('conflict', details) });

    await press('linked.key.renew');
    await press('linked.key.renew', dialog());

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('MacBook')).toBeTruthy();
  });
});

describe('showing a code', () => {
  it('should go from the code to the number to a yes, and say who is linked', async () => {
    const { daemon } = await open(state(), { 'POST /api/link/pairing': waiting, 'POST /api/link/pairing/confirm': { side: 'shows', step: { state: 'confirm', number: '012345', ...there() } } });

    await press('linked.add.show');
    await moveOn(daemon, waiting());
    expect(screen.getByText(CODE)).toBeTruthy();
    expect(screen.getByText('192.168.1.20:4347')).toBeTruthy();

    await moveOn(daemon, { side: 'shows', step: { state: 'number', number: '012345', ...there() } });
    expect(screen.queryByText(CODE)).toBeNull();
    expect(screen.getByText('012 345')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'linked.add.confirm.link' })).toBeNull();

    await moveOn(daemon, { side: 'shows', step: { state: 'confirm', number: '012345', ...there() } });
    await press('linked.add.confirm.link');
    expect(bodies(daemon, 'POST /api/link/pairing/confirm')).toEqual([{}]);

    daemon.answers['GET /api/link'] = state([machine({ id: 'm1' })]);
    await moveOn(daemon, { side: 'shows', step: { state: 'paired', machineId: 'm1' } });
    expect(screen.getByText(/linked.add.paired .*paired_next/)).toBeTruthy();
    // Ready for the next one: any number can be linked.
    expect(screen.getByText('linked.add.more')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'linked.add.show' })).toBeTruthy();
  });

  it('should let the owner refuse a computer that is not theirs', async () => {
    const { daemon } = await open(state(), { 'POST /api/link/pairing/reject': { ok: true } });
    await moveOn(daemon, { side: 'shows', step: { state: 'number', number: '012345', ...there() } });

    daemon.answers['GET /api/link/pairing'] = { pairing: { side: 'shows', step: { state: 'failed', problem: 'rejected' } } };
    await press('linked.add.compare.not_mine');

    expect(bodies(daemon, 'POST /api/link/pairing/reject')).toHaveLength(1);
    expect(screen.getByText('linked.add.problem.rejected')).toBeTruthy();
  });

  it('should withdraw a code that was not used when the page is left, and nothing that has gone further', async () => {
    const first = await open(state(), { 'POST /api/link/pairing': waiting });
    first.daemon.answers['GET /api/link/pairing'] = () => ({ pairing: waiting() });
    await press('linked.add.show');
    await act(() => first.router.navigate('/settings'));
    await settle();
    expect(bodies(first.daemon, 'DELETE /api/link/pairing')).toHaveLength(1);
    first.unmount();

    const next = await open(state(), { 'POST /api/link/pairing': waiting });
    await press('linked.add.show');
    seq = 10;
    await moveOn(next.daemon, { side: 'shows', step: { state: 'number', number: '012345', ...there() } });
    await act(() => next.router.navigate('/settings'));
    await settle();
    expect(bodies(next.daemon, 'DELETE /api/link/pairing')).toHaveLength(0);
  });
});

describe('entering a code', () => {
  const two = [
    { name: 'MacBook', address: '192.168.1.30:4347' },
    { name: 'MacBook', address: '192.168.1.31:4347' },
  ];

  it('should offer what was found, pick nothing by itself, and tell equal names apart', async () => {
    const { daemon } = await open(state(), { 'POST /api/link/find': { endsAt: null, machines: two }, 'POST /api/link/join': connecting });
    await press('linked.add.enter');
    expect(screen.getByText('linked.add.join.same_name')).toBeTruthy();
    for (const option of screen.getAllByRole<HTMLInputElement>('radio')) expect(option.checked).toBe(false);

    type('linked.add.join.code', 'abcd 2345 efgh 6789');
    await press('linked.add.join.submit');
    expect(screen.getByText('linked.add.join.pick')).toBeTruthy();
    expect(daemon.changes().filter(({ call }) => call.endsWith('join'))).toEqual([]);

    fireEvent.click(screen.getByRole('radio', { name: /192\.168\.1\.31/ }));
    daemon.answers['GET /api/link/pairing'] = { pairing: connecting };
    await press('linked.add.join.submit');

    expect(bodies(daemon, 'POST /api/link/join')).toEqual([{ address: '192.168.1.31:4347', code: CODE }]);
    expect(screen.getByText('linked.add.connecting')).toBeTruthy();
  });

  it('should show one that answers later, also beside an address that is being typed', async () => {
    const { daemon } = await open(state(), { 'POST /api/link/find': { endsAt: until(), machines: [] }, 'GET /api/link/find': { endsAt: until(), machines: [] } });
    await press('linked.add.enter');
    expect(screen.getByText('linked.add.join.looking')).toBeTruthy();
    fireEvent.focus(screen.getByLabelText('linked.add.join.address'));

    daemon.answers['GET /api/link/find'] = { endsAt: null, machines: two.slice(0, 1) };

    expect(await screen.findByRole('radio', { name: /192\.168\.1\.30/ }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByLabelText('linked.add.join.address')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'linked.add.join.look' })).toBeTruthy();
  });

  it('should take a typed address, then the number, and wait for the yes on the other side', async () => {
    const { daemon } = await open(state(), { 'POST /api/link/join': connecting, 'POST /api/link/pairing/confirm': { side: 'types', step: { state: 'confirm', ...there() } } });
    await press('linked.add.enter');
    expect(screen.getByText('linked.add.join.none')).toBeTruthy();
    type('linked.add.join.address', 'http://mac');
    await press('linked.add.join.submit');
    expect(screen.getByText('linked.add.join.address_invalid')).toBeTruthy();
    expect(screen.getByText('linked.add.join.code_invalid')).toBeTruthy();

    type('linked.add.join.address', ' Mac.local ');
    type('linked.add.join.code', CODE);
    await press('linked.add.join.submit');
    expect(bodies(daemon, 'POST /api/link/join')).toEqual([{ address: 'mac.local', code: CODE }]);

    await moveOn(daemon, { side: 'types', step: { state: 'number', ...there() } });
    type('linked.add.compare.label', '12');
    await press('linked.add.compare.submit');
    expect(screen.getByText('linked.add.compare.invalid')).toBeTruthy();
    daemon.answers['GET /api/link/pairing'] = { pairing: { side: 'types', step: { state: 'confirm', ...there() } } };
    type('linked.add.compare.label', '012 345');
    await press('linked.add.compare.submit');

    expect(bodies(daemon, 'POST /api/link/pairing/confirm')).toEqual([{ number: '012345' }]);
    expect(screen.getByText('linked.add.confirm.there')).toBeTruthy();
  });

  it.each(['unreachable', 'wrong_code'])('should keep what was typed after %s, because the code still works', async problem => {
    const { daemon } = await open(state(), { 'POST /api/link/join': connecting });
    await press('linked.add.enter');
    type('linked.add.join.address', 'mac.local');
    type('linked.add.join.code', CODE);
    await press('linked.add.join.submit');

    await moveOn(daemon, failed(problem));

    expect(screen.getByText(`linked.add.problem.${problem}`)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('linked.add.join.address').value).toBe('mac.local');
    expect(screen.getByLabelText<HTMLInputElement>('linked.add.join.code').value).toBe(CODE);
  });

  it.each([
    ['expired', {}, 'expired'],
    ['wrong_number', {}, 'wrong_number'],
    ['version', { versions: { here: '0.4.0', there: '0.3.1' } }, 'version'],
    ['version', {}, 'version_plain'],
    ['same_machine', {}, 'same_machine'],
    ['disconnected', {}, 'disconnected'],
  ])('should say what %s means and start again without the old code', async (problem, more, text) => {
    const { daemon } = await open(state(), { 'POST /api/link/join': connecting });
    await press('linked.add.enter');
    type('linked.add.join.address', 'mac.local');
    type('linked.add.join.code', CODE);
    await press('linked.add.join.submit');

    await moveOn(daemon, failed(problem, more));
    expect(screen.getByText(`linked.add.problem.${text}`)).toBeTruthy();
    await press('linked.add.enter');

    expect(screen.queryByText(`linked.add.problem.${text}`)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('linked.add.join.code').value).toBe('');
  });

  it('should not bring up how an earlier pairing ended', async () => {
    await open(state(), { 'GET /api/link/pairing': { pairing: failed('expired') } });

    expect(screen.queryByText('linked.add.problem.expired')).toBeNull();
    expect(screen.getByRole('button', { name: 'linked.add.show' })).toBeTruthy();
  });
});

describe('a computer that is not found or not reached', () => {
  it.each(['macos', 'windows'] as const)('should name the permission of a Mac only there (%s)', async on => {
    const { daemon } = await open(state([machine({ state: 'offline' })]), { 'GET /api/system': system({ system: on }), 'POST /api/link/join': connecting });
    const isNamed = (text: RegExp) => (screen.queryByText(text) !== null) === (on === 'macos');
    expect(isNamed(/linked\.list\.offline_mac/)).toBe(true);

    await press('linked.add.enter');
    expect(screen.getByText(/linked\.add\.join\.none/)).toBeTruthy();
    expect(isNamed(/linked\.add\.join\.none_mac/)).toBe(true);
    type('linked.add.join.address', 'mac.local');
    type('linked.add.join.code', CODE);
    await press('linked.add.join.submit');
    await moveOn(daemon, failed('unreachable'));
    expect(isNamed(/linked\.add\.problem\.unreachable .*none_mac/)).toBe(true);
  });
});

describe('the linked computers', () => {
  it('should show each with its part, whether it is there, and what keeps it from working', async () => {
    const machines = [
      machine({ id: 'm1', name: 'MacBook', offer }),
      machine({ id: 'm2', name: 'Studio', state: 'offline', lending: lending({ mode: 'checks' }) }),
      machine({ id: 'm3', name: 'Old PC', state: 'version_mismatch', version: '0.3.1' }),
      machine({ id: 'm4', name: 'Copy', state: 'key_copied' }),
      machine({ id: 'm5', name: 'Gone', state: 'unlinked' }),
    ];
    await open(state(machines), { 'GET /api/system': system() });
    const row = (name: string) => within(screen.getByText(name).closest('li')!);

    expect(row('MacBook').getByText('linked.list.helper')).toBeTruthy();
    expect(row('MacBook').getByText('linked.list.online')).toBeTruthy();
    expect(row('Studio').getByText('linked.list.main')).toBeTruthy();
    expect(row('Studio').getByText('linked.list.seen')).toBeTruthy();
    expect(row('Old PC').getByText('linked.list.mismatch')).toBeTruthy();
    expect(row('Copy').getByText('linked.list.copied')).toBeTruthy();
    expect(row('Copy').queryByRole('button')).toBeNull();
    expect(screen.queryByText('Gone')).toBeNull();
  });

  it('should say what ends before it unlinks', async () => {
    const { daemon } = await open(state([machine({ running: { there: 2, here: 0 } })]), { 'DELETE /api/machines/m1': { ok: true } });

    await press('linked.unlink.name');
    expect(dialog().getByText('linked.unlink.there')).toBeTruthy();
    expect(dialog().queryByText('linked.unlink.here')).toBeNull();
    expect(daemon.changes()).toEqual([]);
    daemon.answers['GET /api/link'] = state([machine({ state: 'unlinked' })]);
    await press('linked.unlink.action', dialog());
    act(() => daemon.sendEvents(event(11, 'machine.unlinked', { machineId: 'm1' })));
    await settle();

    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/machines/m1']);
    expect(screen.queryByText('MacBook')).toBeNull();
  });

  it('should keep the link and say why when a project is on its way there', async () => {
    await open(state([machine()]), { 'DELETE /api/machines/m1': failWith('conflict') });
    await press('linked.unlink.name');
    await press('linked.unlink.action', dialog());

    expect(screen.getByText('linked.unlink.moving')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('lending', () => {
  const LEND = 'PUT /api/machines/m1/lending';
  const mode = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name: new RegExp(`^linked\\.lending\\.${name}\\s*linked`) });
  const openLending = async (own: Partial<MachineView> = {}, others: MachineView[] = [], more: ReturnType<typeof account>[] = []) => {
    const opened = await open(state([machine(own), ...others]), { [LEND]: machine(), 'GET /api/overview': overview({ accounts: [account({ id: 'a1', alias: 'Work', provider: 'claude' }), ...more] }) });
    fireEvent.click(screen.getAllByRole('button', { name: 'linked.list.change_name' })[0]!);
    await settle();
    return opened;
  };

  it('should lend nothing at first, and say what anything else allows', async () => {
    await openLending();

    expect(mode('off').checked).toBe(true);
    expect(screen.getByText('linked.lending.risk')).toBeTruthy();
    expect(screen.queryByText('linked.lending.awake')).toBeNull();
  });

  it('should lend only checks with one choice', async () => {
    const { daemon } = await openLending();

    fireEvent.click(mode('checks'));
    expect(screen.getByText('linked.lending.awake')).toBeTruthy();
    await press('linked.save');

    expect(bodies(daemon, LEND)).toEqual([{ lending: lending({ mode: 'checks' }) }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should lend what the owner chooses', async () => {
    const { daemon } = await openLending({ roles: [{ name: 'backend', title: 'Backend' }] });

    fireEvent.click(mode('custom'));
    // How much runs here is chosen once, on the page.
    expect(within(screen.getByRole('dialog')).queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: /linked\.lending\.reports/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Backend' }));
    expect(screen.getByText('linked.lending.accounts_missing')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Work' }));
    expect(screen.queryByText('linked.lending.accounts_missing')).toBeNull();
    await press('linked.save');

    expect(bodies(daemon, LEND)).toEqual([{ lending: lending({ mode: 'custom', reports: true, roles: ['backend'], accounts: ['a1'] }) }]);
  });

  it('should not let a Codex account be chosen, and say why', async () => {
    const codex = account({ id: 'a2', alias: 'Codex Work', provider: 'codex' });
    // As if it had been chosen before that rule.
    const { daemon } = await openLending({ lending: lending({ mode: 'custom', reports: true, accounts: ['a2'] }) }, [], [codex]);
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Codex Work' });
    expect([box.disabled, box.checked]).toEqual([true, false]);
    expect(screen.getByText('linked.lending.accounts_codex')).toBeTruthy();
    expect(screen.getByText('linked.lending.accounts_missing')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Work' }));
    await press('linked.save');

    expect(bodies(daemon, LEND)).toEqual([{ lending: lending({ mode: 'custom', reports: true, accounts: ['a1'] }) }]);
  });

  it('should take every right back with "nothing"', async () => {
    const { daemon } = await openLending({ lending: lending({ mode: 'custom', full: true, foreign: true, accounts: ['a1'] }), running: { there: 0, here: 1 } });
    expect(screen.getByText('linked.lending.ends')).toBeTruthy();

    fireEvent.click(mode('off'));
    await press('linked.save');

    expect(bodies(daemon, LEND)).toEqual([{ lending: DEFAULT_LENDING }]);
  });

  it('should want a word of the owner before it works for one more', async () => {
    const { daemon } = await openLending({}, [machine({ id: 'm2', name: 'Studio', lending: lending({ mode: 'checks' }) })]);
    expect(screen.queryByText('linked.lending.several')).toBeNull();

    fireEvent.click(mode('checks'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'linked.save' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'linked.lending.several_confirm' }));
    await press('linked.save');

    expect(bodies(daemon, LEND)).toEqual([{ lending: lending({ mode: 'checks' }), severalMains: true }]);
  });

  it('should set at the one place how much runs here for all of them', async () => {
    const { daemon } = await open(state([machine({ lending: lending({ mode: 'checks' }) })]), { 'PATCH /api/settings/machine': { ...settings, machine: { linkSlots: 4 } } });

    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    type('linked.together.label', '4');
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/settings/machine', body: { linkSlots: 4 } }]);
    expect(screen.getByLabelText<HTMLSelectElement>('linked.together.label').value).toBe('4');
  });
});
