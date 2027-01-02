import type { MachineView } from '@orc/contracts';
import { screen, within } from '@testing-library/react';
import { openApp } from '../../../../../testing/app';
import { linked, load, machine, offer, overview, task } from '../../../../../testing/fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

const tasks = ['one', 'two', 'three'].map(title => task({ id: title, title, state: 'running', machineId: 'm1' }));
const open = (machines: MachineView[], rows = tasks) => openApp('/', { ...linked(machines), 'GET /api/overview': overview({ tasks: rows }) });
const helpers = () => screen.queryByRole('region', { name: 'linked.rail.title' });
const rows = () => [...helpers()!.querySelectorAll('ul')[0]!.children].map(row => within(row as HTMLElement));

describe('Helpers', () => {
  beforeEach(() => window.localStorage.setItem('minion.side-panel', 'workstation'));
  afterEach(() => window.localStorage.clear());

  it('should not be there without any, also when this computer only works for others', async () => {
    await open([machine({ running: { there: 0, here: 2 } }), machine({ id: 'm2', state: 'unlinked', offer: offer() })], []);

    expect(helpers()).toBeNull();
    expect(screen.getByText('linked.rail.for_others')).toBeTruthy();
  });

  it('should show the slots and what each does, and only count what is too much to list', async () => {
    await open([machine({ offer: offer({ slots: 4, free: 0 }), running: { there: 4, here: 0 } })]);

    const [mac] = rows();
    expect(mac!.getByText('linked.rail.slots')).toBeTruthy();
    expect(mac!.getAllByRole('link').map(({ textContent }) => textContent)).toEqual(['one', 'two']);
    expect(mac!.getByText('linked.rail.more')).toBeTruthy();
    // The fourth is a check.
    expect(mac!.getByText('linked.rail.checks')).toBeTruthy();
  });

  it('should say in short how busy one is, as soon as that is known', async () => {
    await open([machine({ offer: offer(), load: load() }), machine({ id: 'm2', offer: offer() })]);
    expect(rows().map(row => row.queryByText('linked.rail.load') !== null)).toEqual([true, false]);
  });

  it('should keep six of them apart, each with its own state', async () => {
    const six = ['A', 'B', 'C', 'D', 'E', 'F'].map((name, index) => machine({ id: `m${index + 1}`, name, offer: offer({ free: 2 }) }));
    six[1] = { ...six[1]!, state: 'offline' };
    six[2] = { ...six[2]!, state: 'version_mismatch' };
    await open(six);

    expect(rows()).toHaveLength(6);
    expect(rows()[1]!.getByText('linked.rail.away')).toBeTruthy();
    expect(rows()[1]!.queryByText('linked.rail.slots')).toBeNull();
    expect(rows()[2]!.getByText('linked.rail.version')).toBeTruthy();
    expect(rows()[5]!.getByText('linked.rail.idle')).toBeTruthy();
    expect(rows().filter(row => row.queryAllByRole('link').length > 0)).toHaveLength(1);
  });
});
