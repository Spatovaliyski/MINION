import type { HandoverView, MachineView } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { installDialog } from '../../../testing/dialog';
import { event, handover, linked, machine, overview, project, snapshot } from '../../../testing/fixtures';

vi.mock('@orc/contracts', async load => ({ ...(await load<object>()), LINK_ENABLED: true }));
beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const TAKE = 'POST /api/handovers/h1/take';
const UNLINK = 'DELETE /api/machines/m1';
const copy = (o: Partial<HandoverView> = {}) => handover({ direction: 'in', projectId: 'p9', projectName: 'shop', state: 'prepared', ...o });
const open = async (state: MachineView['state'], moves = [copy()], answers: Answers = {}) =>
  (await openApp('/settings/linked-computers', { ...linked([machine({ state })], moves), 'GET /api/settings': { general: {}, machine: { linkSlots: 2 } }, ...answers })).daemon;
type Daemon = Awaited<ReturnType<typeof open>>;

const dialog = () => within(screen.getByRole('dialog'));
const press = async (name: string, where: Pick<typeof screen, 'getByRole'> = screen) => {
  fireEvent.click(where.getByRole('button', { name }));
  await settle();
};
const button = (name: string) => dialog().getByRole<HTMLButtonElement>('button', { name });
const offer = () => screen.queryByRole('button', { name: 'mainComputer.waiting.take_name' });
const type = (value: string) => fireEvent.change(dialog().getByRole('textbox'), { target: { value } });
const tick = () => fireEvent.click(dialog().getByRole('checkbox'));
const submit = async () => {
  fireEvent.submit(dialog().getByRole('textbox').closest('form')!);
  await settle();
};
/** The daemon says that something about the linked computers is new. */
const become = async (daemon: Daemon, state: MachineView['state'], moves: HandoverView[]) => {
  Object.assign(daemon.answers, linked([machine({ state })], moves));
  act(() => daemon.sendEvents(event(11, 'machine.updated', { machine: machine({ state }) })));
  await settle();
};

describe('taking over a project whose old main computer is gone', () => {
  it.each(['offline', 'unlinked', 'key_copied'] as const)('should be offered after the normal way while that computer is %s', async state => {
    await open(state);
    expect(screen.getByText('mainComputer.waiting.text')).toBeTruthy();
    expect(screen.getByText('mainComputer.strip.waits')).toBeTruthy();
    const first = screen.getByText(`mainComputer.waiting.${state === 'offline' ? 'offline' : 'unlinked'}`);
    expect(first.compareDocumentPosition(offer()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Only that computer could stop it now.
    expect(screen.queryByRole('button', { name: 'mainComputer.move.stop' })).toBeNull();
  });

  it.each<[string, MachineView['state'], Partial<HandoverView>]>([
    ['the other computer is connected', 'connected', {}],
    ['the other computer only has another version', 'version_mismatch', {}],
    ['not all is here', 'offline', { state: 'copying' }],
    ['it goes the other way', 'offline', { direction: 'out' }],
    ['it was given up already', 'offline', { state: 'released' }],
  ])('should not be offered while %s', async (_, state, move) => {
    await open(state, [copy(move)]);
    expect(screen.getByRole('group', { name: /mainComputer\.move\./ })).toBeTruthy();
    expect(offer()).toBeNull();
  });

  it('should be decided on the PC itself', async () => {
    await open('offline', [copy()], { 'GET /api/auth/me': { device: {}, local: false } });
    expect(screen.getByText('mainComputer.waiting.offline')).toBeTruthy();
    expect(offer()).toBeNull();
  });

  it('should need the right name and the confirmation, and then wait for the owner like any other', async () => {
    const daemon = await open('offline', [copy()], { [TAKE]: project() });
    await press('mainComputer.waiting.take_name');
    for (const key of ['only', 'until', 'after']) expect(dialog().getByText(`mainComputer.take.${key}`)).toBeTruthy();

    type('shop');
    await submit();
    type('sho');
    tick();
    await submit();
    expect(button('mainComputer.take.submit').disabled).toBe(true);
    expect(daemon.changes()).toEqual([]);

    type(' shop ');
    expect(button('mainComputer.take.submit').disabled).toBe(false);
    Object.assign(daemon.answers, linked([machine({ state: 'unlinked' })], [copy({ state: 'done', needsConfirmation: true })]));
    await submit();
    expect(daemon.changes()).toEqual([{ call: TAKE, body: { name: 'shop' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('group', { name: 'mainComputer.arrived.title: shop' })).toBeTruthy();
  });

  it('should forget what was typed when it is closed', async () => {
    await open('offline');
    await press('mainComputer.waiting.take_name');
    type('shop');
    tick();
    await press('mainComputer.cancel', dialog());
    await press('mainComputer.waiting.take_name');
    expect(dialog().getByRole<HTMLInputElement>('textbox').value).toBe('');
    expect(dialog().getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  });

  it('should say why it was refused when the other computer came back just before', async () => {
    const daemon = await open('offline', [copy()], { [TAKE]: failWith('conflict') });
    await press('mainComputer.waiting.take_name');
    type('shop');
    tick();
    Object.assign(daemon.answers, linked([machine()], [copy()]));
    await submit();

    expect(screen.getByText('mainComputer.take.conflict')).toBeTruthy();
    expect(dialog().getByText('mainComputer.take.back')).toBeTruthy();
    expect(button('mainComputer.take.submit').disabled).toBe(true);
  });

  it('should no longer be sent once the other computer comes back while the question is open', async () => {
    const daemon = await open('offline', [copy()], { [TAKE]: project() });
    await press('mainComputer.waiting.take_name');
    type('shop');
    tick();
    await become(daemon, 'connected', [copy()]);

    expect(dialog().getByText('mainComputer.take.back')).toBeTruthy();
    await submit();
    expect(daemon.changes()).toEqual([]);
  });

  it('should be the way in the settings of a project that is coming back, in place of the older copy', async () => {
    const view = project({ main: { state: 'elsewhere', machineId: 'm1', epoch: 2 } });
    await openApp('/projects/p1/settings', {
      ...linked([machine({ state: 'unlinked' })], [copy({ projectId: 'p1' })]),
      'GET /api/overview': overview({ projects: [view] }),
      'GET /api/projects/p1/snapshot': snapshot({ project: view }),
      'GET /api/projects/p1/config': { found: false, config: null, error: null },
      'GET /api/projects/p1/command-rules': { rules: [] },
    });
    expect(offer()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'mainComputer.elsewhere.recover' })).toBeNull();
  });
});

describe('unlinking a computer whose project waits here', () => {
  const unlink = () => press('linked.unlink.name');

  it('should show why it was refused, and both ways on', async () => {
    const daemon = await open('offline', [], { [UNLINK]: failWith('conflict', { reason: 'copy' }) });
    await unlink();
    Object.assign(daemon.answers, linked([machine({ state: 'offline' })], [copy()]));
    await press('linked.unlink.action', dialog());

    expect(screen.getByText('mainComputer.waiting.refused')).toBeTruthy();
    expect(screen.queryByText('linked.unlink.moving')).toBeNull();
    expect(dialog().getByText('mainComputer.waiting.why')).toBeTruthy();
    expect(button('mainComputer.waiting.take_name')).toBeTruthy();
    expect(button('mainComputer.waiting.delete')).toBeTruthy();
    expect(dialog().queryByRole('button', { name: 'linked.unlink.action' })).toBeNull();
  });

  it('should lead to the take-over', async () => {
    const daemon = await open('offline', [copy({ id: 'h0', projectName: 'other', projectId: 'p8' }), copy()], { [TAKE]: project() });
    await unlink();
    fireEvent.click(dialog().getAllByRole('button', { name: 'mainComputer.waiting.take_name' })[1]!);
    await settle();
    type('shop');
    tick();
    await submit();
    expect(daemon.changes()).toEqual([{ call: TAKE, body: { name: 'shop' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should delete the copy only after a confirmation of its own', async () => {
    const daemon = await open('offline', [copy()], { [UNLINK]: { ok: true } });
    await unlink();
    await press('mainComputer.waiting.delete', dialog());
    expect(dialog().getByText('mainComputer.waiting.delete_warning')).toBeTruthy();
    expect(button('mainComputer.waiting.delete').disabled).toBe(true);
    expect(daemon.changes()).toEqual([]);

    tick();
    await press('mainComputer.waiting.delete', dialog());
    expect(daemon.changes()).toEqual([{ call: UNLINK, body: { copyMayGo: true } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should not delete it once the other computer is back', async () => {
    const daemon = await open('offline');
    await unlink();
    await press('mainComputer.waiting.delete', dialog());
    tick();
    await become(daemon, 'connected', [copy()]);
    expect(button('mainComputer.waiting.delete').disabled).toBe(true);
    expect(dialog().getByText('mainComputer.take.back')).toBeTruthy();
  });

  it('should have to wait while the other computer is connected', async () => {
    await open('connected');
    await unlink();
    expect(dialog().getByText('linked.unlink.wait')).toBeTruthy();
    expect(button('linked.unlink.action').disabled).toBe(true);
  });

  it('should offer to delete the copy of one that is no longer in the list', async () => {
    const daemon = await open('unlinked', [copy()], { [UNLINK]: { ok: true } });
    await press('mainComputer.waiting.delete');
    expect(dialog().queryByText('mainComputer.waiting.delete_unlinks')).toBeNull();
    tick();
    await press('mainComputer.waiting.delete', dialog());
    expect(daemon.changes()).toEqual([{ call: UNLINK, body: { copyMayGo: true } }]);
  });
});
