import type { LinkState } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../../../testing/app';
import { failWith } from '../../../../../../../testing/daemon';
import { installDialog } from '../../../../../../../testing/dialog';
import { linked, machine, T0 } from '../../../../../../../testing/fixtures';

vi.mock('@orc/contracts', async load => ({ ...(await load<object>()), LINK_ENABLED: true }));
beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const DELETE = 'DELETE /api/machines/m1/copies/p1';
const copy = { machineId: 'm1', projectId: 'p1', name: 'demo', bytes: 2048, lastUsedAt: T0, deletesAt: T0 + 86_400_000 };
const withCopies = (copies: (typeof copy)[]): LinkState => ({
  link: { state: 'on', note: null },
  machines: [machine(), machine({ id: 'm2', name: 'Studio' })],
  local: { port: 4347, addresses: [], fingerprint: 'f', machines: [], copies },
});
const open = async (copies: (typeof copy)[], answers: Record<string, unknown> = {}) =>
  (await openApp('/settings/linked-computers', { ...linked([]), 'GET /api/link': withCopies(copies), 'GET /api/settings': { general: {}, machine: { linkSlots: 2 } }, ...answers })).daemon;
const group = () => screen.queryByRole('region', { name: 'linked.copies.title' });
const press = async (name: string, where: Pick<typeof screen, 'getAllByRole'> = screen) => {
  fireEvent.click(where.getAllByRole('button', { name })[0]!);
  await settle();
};
const dialog = () => within(screen.getByRole('dialog'));

describe('Copies', () => {
  it('should not be there without any', async () => {
    await open([]);
    expect(group()).toBeNull();
  });

  it('should list each, and delete one only after a question', async () => {
    const other = { ...copy, machineId: 'm2' };
    const daemon = await open([copy, other], { [DELETE]: { ok: true } });
    // Two main computers can have the same project.
    expect(within(group()!).getAllByText('demo')).toHaveLength(2);

    await press('linked.copies.delete_name');
    expect(dialog().getByText('linked.copies.text')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    daemon.answers['GET /api/link'] = withCopies([other]);
    await press('linked.copies.delete', dialog());

    expect(daemon.changes().map(({ call }) => call)).toEqual([DELETE]);
    expect(within(group()!).getAllByText('demo')).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should keep one that work still uses, and say so', async () => {
    await open([copy], { [DELETE]: failWith('busy') });
    await press('linked.copies.delete_name');
    await press('linked.copies.delete', dialog());

    expect(screen.getByText('linked.copies.busy')).toBeTruthy();
    expect(within(group()!).getByText('demo')).toBeTruthy();
  });
});
