import type { HandoverView } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../../../testing/app';
import { failWith } from '../../../../../../../testing/daemon';
import { installDialog } from '../../../../../../../testing/dialog';
import { handover, linked, machine } from '../../../../../../../testing/fixtures';

vi.mock('@orc/contracts', async load => ({ ...(await load<object>()), LINK_ENABLED: true }));
beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const incoming = (o: Partial<HandoverView>) => handover({ direction: 'in', projectId: 'p9', projectName: 'shop', ...o });
const open = (moves: HandoverView[]) =>
  openApp('/settings/linked-computers', { ...linked([machine(), machine({ id: 'm2', name: 'Studio' })], moves), 'GET /api/settings': { general: {}, machine: { linkSlots: 2 } } });
const moves = () => screen.queryByRole('region', { name: 'mainComputer.moves' });

describe('Moves', () => {
  it('should not be there while nothing moves', async () => {
    await open([handover({ state: 'done' })]);
    expect(moves()).toBeNull();
  });

  it('should show several at once, to and from different computers', async () => {
    await open([handover({ state: 'copying' }), incoming({ id: 'h2', machineId: 'm2', state: 'draining' }), incoming({ id: 'h3', projectId: 'p8' })]);

    const shown = within(moves()!);
    expect(shown.getByRole('group', { name: 'mainComputer.move.to' })).toBeTruthy();
    expect(shown.getByRole('group', { name: 'mainComputer.move.from' })).toBeTruthy();
    expect(shown.getByRole('group', { name: 'mainComputer.proposal.title: shop' })).toBeTruthy();
    // What comes in has no page of its own yet, so every page says so.
    expect(screen.getByText('mainComputer.strip.coming')).toBeTruthy();
  });

  it('should lead to a project that was given to a computer which is no longer linked', async () => {
    await openApp('/settings/linked-computers', { ...linked([machine({ state: 'unlinked' })], [handover({ state: 'released' })]), 'GET /api/settings': { general: {}, machine: { linkSlots: 2 } } });
    expect(within(moves()!).getByText('mainComputer.given.lost')).toBeTruthy();
    expect(within(moves()!).queryByRole('group')).toBeNull();
    expect(within(moves()!).getByRole('button', { name: 'mainComputer.given.open' })).toBeTruthy();
  });

  it('should say why one did not come', async () => {
    await open([incoming({ state: 'cancelled', problem: 'disk' })]);
    expect(within(moves()!).getByText(/problem\.disk mainComputer\.broke\.stays_in/)).toBeTruthy();
  });
});

describe('unlinking while a project was given up and not taken yet', () => {
  const UNLINK = 'DELETE /api/machines/m1';
  const start = async (state: 'connected' | 'offline', move: Partial<HandoverView>, answers: Record<string, unknown> = {}) => {
    const { daemon } = await openApp('/settings/linked-computers', {
      ...linked([machine({ state })], [handover({ state: 'released', ...move })]),
      'GET /api/settings': { general: {}, machine: { linkSlots: 2 } },
      ...answers,
    });
    fireEvent.click(screen.getByRole('button', { name: 'linked.unlink.name' }));
    await settle();
    return daemon;
  };
  const dialog = () => within(screen.getByRole('dialog'));
  const action = () => dialog().getByRole<HTMLButtonElement>('button', { name: 'linked.unlink.action' });

  it('should have to wait while the other computer is connected', async () => {
    await start('connected', {});
    expect(dialog().getByText('linked.unlink.wait')).toBeTruthy();
    expect(action().disabled).toBe(true);
  });

  it('should name the normal way, and warn, before it goes on', async () => {
    const daemon = await start('offline', {}, { [UNLINK]: { ok: true } });
    expect(dialog().getByText('mainComputer.given.not_there mainComputer.given.turn_on')).toBeTruthy();
    expect(dialog().getByText('mainComputer.recover.only')).toBeTruthy();
    expect(dialog().getByText('mainComputer.given.back')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);

    fireEvent.click(action());
    await settle();
    expect(daemon.changes().map(({ call }) => call)).toEqual([UNLINK]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should be refused, and say why, when that computer came back just before', async () => {
    const daemon = await start('offline', {}, { [UNLINK]: failWith('conflict') });
    Object.assign(daemon.answers, linked([machine()], [handover({ state: 'released' })]));
    fireEvent.click(action());
    await settle();

    expect(screen.getByText('linked.unlink.moving')).toBeTruthy();
    expect(dialog().getByText('linked.unlink.wait')).toBeTruthy();
    expect(dialog().queryByText('mainComputer.recover.only')).toBeNull();
    expect(action().disabled).toBe(true);
  });

  it('should not offer to take back one that was on its way here', async () => {
    await start('offline', { direction: 'in' });
    expect(dialog().getByText('linked.unlink.coming')).toBeTruthy();
    expect(dialog().queryByText('mainComputer.given.back')).toBeNull();
  });
});
