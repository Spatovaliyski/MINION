import type { HandoverView } from '@orc/contracts';
import { screen, within } from '@testing-library/react';
import { openApp } from '../../../../../../../testing/app';
import { handover, linked, machine } from '../../../../../../../testing/fixtures';

vi.mock('@orc/contracts', async load => ({ ...(await load<object>()), LINK_ENABLED: true }));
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

  it('should say why one did not come', async () => {
    await open([incoming({ state: 'cancelled', problem: 'disk' })]);
    expect(within(moves()!).getByText(/problem\.disk mainComputer\.broke\.stays_in/)).toBeTruthy();
  });
});
