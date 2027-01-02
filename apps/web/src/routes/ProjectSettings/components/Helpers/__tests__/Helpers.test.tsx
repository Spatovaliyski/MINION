import type { MachineView, Offer, ProjectView } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { installDialog } from '../../../../../testing/dialog';
import { machine, overview, project, snapshot } from '../../../../../testing/fixtures';

beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const SAVE = 'PUT /api/projects/p1/machines';
const PLACE = 'PATCH /api/projects/p1';
const offer: Offer = { mode: 'checks', reports: false, roles: [], slots: 1, full: false, foreign: false, free: 1, lendsToOthers: true };
const gates = ['typecheck', 'boundaries', 'test'].map(name => ({ name, run: `npm run ${name}`, timeoutSec: 900, exclusive: false, beforeReview: true }));
const config = { found: true, config: { baseBranch: 'main', setup: null, setupTimeoutSec: 900, gates, protectedPaths: [], hash: 'h' }, error: null };
const two = [machine({ offer }), machine({ id: 'm2', name: 'Studio', state: 'offline' })];

const open = async (machines: MachineView[], o: Partial<ProjectView> = {}, local = true) => {
  const view = project(o);
  const { daemon } = await openApp('/projects/p1/settings', {
    'GET /api/auth/me': { device: {}, local },
    'GET /api/overview': overview({ projects: [view] }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view }),
    'GET /api/projects/p1/config': config,
    'GET /api/projects/p1/command-rules': { rules: [] },
    'GET /api/link': { link: { state: 'on', note: null }, machines, local: null },
    [SAVE]: view,
    [PLACE]: view,
  });
  return daemon;
};
const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const region = () => within(screen.getByRole('region', { name: 'linked.project.title' }));
const of = (name: string) => within(region().getByRole('group', { name }));
const use = (name: string) => of(name).getByRole<HTMLInputElement>('switch', { name: 'linked.project.use' });
const dialog = () => within(screen.getByRole('dialog'));
const place = () => region().queryByRole<HTMLSelectElement>('combobox', { name: 'linked.project.place.label' });
const ticked = () => region().getAllByRole<HTMLInputElement>('checkbox').filter(box => box.checked).length;

describe('Helpers', () => {
  it('should lead to linking while there is none', async () => {
    await open([machine({ state: 'unlinked' })]);

    expect(region().getByText('linked.project.none')).toBeTruthy();
    expect(region().queryByRole('checkbox')).toBeNull();
    await click(region().getByRole('button', { name: 'linked.project.link_one' }));
    expect(screen.getByRole('heading', { name: 'linked.title' })).toBeTruthy();
  });

  it('should say what goes over before a computer is used, and send no ignored files by itself', async () => {
    const daemon = await open(two, { helpers: [{ machineId: 'm2', sendIgnoredFiles: true }] });
    expect(use('MacBook').checked).toBe(false);
    expect(use('Studio').checked).toBe(true);

    await click(use('MacBook'));
    expect(dialog().getByText('linked.project.share.history')).toBeTruthy();
    expect(dialog().getByText('linked.project.share.others')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    await click(dialog().getByRole('button', { name: 'linked.project.share.action' }));

    const helpers = [{ machineId: 'm2', sendIgnoredFiles: true }, { machineId: 'm1', sendIgnoredFiles: false }];
    expect(daemon.changes()).toEqual([{ call: SAVE, body: { helpers, helperGates: null } }]);
  });

  it('should stop using one of them after a question', async () => {
    const daemon = await open(two, { helpers: two.map(({ id }) => ({ machineId: id, sendIgnoredFiles: false })), helperGates: ['test'] });

    await click(use('MacBook'));
    await click(dialog().getByRole('button', { name: 'linked.project.stop.action' }));

    expect(daemon.changes()).toEqual([{ call: SAVE, body: { helpers: [{ machineId: 'm2', sendIgnoredFiles: false }], helperGates: ['test'] } }]);
  });

  it('should send ignored files to one computer only when that is switched on', async () => {
    const daemon = await open(two, { helpers: two.map(({ id }) => ({ machineId: id, sendIgnoredFiles: false })) });
    expect(of('MacBook').getByText('linked.project.ignored_hint')).toBeTruthy();

    await click(of('MacBook').getByRole('switch', { name: 'linked.project.ignored' }));

    const helpers = [{ machineId: 'm1', sendIgnoredFiles: true }, { machineId: 'm2', sendIgnoredFiles: false }];
    expect(daemon.changes()).toEqual([{ call: SAVE, body: { helpers, helperGates: null } }]);
  });

  it('should count the types and the boundaries unless the owner chose others', async () => {
    const daemon = await open(two, { helpers: [{ machineId: 'm1', sendIgnoredFiles: false }] });
    expect(ticked()).toBe(2);

    await click(region().getByRole('checkbox', { name: 'boundaries' }));

    expect(daemon.changes()).toEqual([{ call: SAVE, body: { helpers: [{ machineId: 'm1', sendIgnoredFiles: false }], helperGates: ['typecheck'] } }]);
  });

  it('should show a choice of no checks as that', async () => {
    await open(two, { helperGates: [] });
    expect(ticked()).toBe(0);
  });

  it('should only be changed on the PC, and only where the project is decided', async () => {
    const first = await open(two, {}, false);
    expect(use('MacBook').disabled).toBe(true);
    expect(first.changes()).toEqual([]);
  });

  it('should let the owner choose where agents work, at once and from a phone too', async () => {
    const daemon = await open(two, { helpers: [{ machineId: 'm1', sendIgnoredFiles: false }] }, false);
    expect(place()!.value).toBe('auto');
    expect(place()!.disabled).toBe(false);

    fireEvent.change(place()!, { target: { value: 'helpers' } });
    await settle();

    expect(daemon.changes()).toEqual([{ call: PLACE, body: { runsOn: 'helpers' } }]);
  });

  it('should not ask where agents work while no linked computer works for the project', async () => {
    await open(two);
    expect(place()).toBeNull();
  });

  it('should say that nothing starts once the last one is gone, and how to change that', async () => {
    const daemon = await open(two, { runsOn: 'helpers' });
    expect(region().getByText('linked.project.place.stuck')).toBeTruthy();

    fireEvent.change(place()!, { target: { value: 'auto' } });
    await settle();

    expect(daemon.changes()).toEqual([{ call: PLACE, body: { runsOn: 'auto' } }]);
  });

  it('should warn before the last one goes that the project runs on', async () => {
    await open(two, { helpers: two.map(({ id }) => ({ machineId: id, sendIgnoredFiles: false })), runsOn: 'helpers' });
    await click(use('MacBook'));
    expect(dialog().getByText('linked.project.stop.tasks')).toBeTruthy();
    expect(dialog().queryByText('linked.project.stop.last')).toBeNull();
  });

  it('should leave it to the computer that decides about the project', async () => {
    await open(two, { main: { state: 'elsewhere', machineId: 'm1', epoch: 2 } });
    expect(screen.queryByRole('region', { name: 'linked.project.title' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/^mainComputer\.elsewhere\.hint/)).toBeTruthy();
  });
});
