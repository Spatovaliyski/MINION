import type { HandoverView, MachineView, ProjectView } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { installDialog } from '../../../../../testing/dialog';
import { event, handover, linked, machine, overview, project, session, snapshot, T0, task } from '../../../../../testing/fixtures';

vi.mock('@orc/contracts', async load => ({ ...(await load<object>()), LINK_ENABLED: true }));
beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const PROPOSE = 'POST /api/projects/p1/handover';
const RECOVER = 'POST /api/projects/p1/recover-main';
const studio = machine({ id: 'm2', name: 'Studio' });
const turn = { id: 'turn1', startedAt: T0 } as never;
const elsewhere = { main: { state: 'elsewhere', machineId: 'm1', epoch: 2 } } as const;

const open = async ({ machines = [machine()], moves = [], o = {}, answers = {} }: { machines?: MachineView[]; moves?: HandoverView[]; o?: Partial<ProjectView>; answers?: Answers } = {}) => {
  const view = project(o);
  const tasks = [task({ title: 'There', state: 'running', machineId: 'm2' })];
  const sessions = [session({ runningTurn: turn }), session({ id: 's2', role: 'dev', taskId: 't1', runningTurn: turn })];
  const { daemon } = await openApp('/projects/p1/settings', {
    ...linked(machines, moves),
    'GET /api/overview': overview({ projects: [view], tasks, sessions }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view, tasks, sessions }),
    'GET /api/projects/p1/config': { found: false, config: null, error: null },
    'GET /api/projects/p1/command-rules': { rules: [] },
    ...answers,
  });
  return daemon;
};
const region = () => within(screen.getByRole('region', { name: 'mainComputer.title' }));
const dialog = () => within(screen.getByRole('dialog'));
const press = async (name: string, where: Pick<typeof screen, 'getByRole'> = region()) => {
  fireEvent.click(where.getByRole('button', { name }));
  await settle();
};
const radio = (name: RegExp) => dialog().getByRole<HTMLInputElement>('radio', { name });

describe('choosing the main computer', () => {
  it('should offer nothing while no computer is linked', async () => {
    await open({ machines: [] });
    expect(region().getByText(/mainComputer\.here\.none/)).toBeTruthy();
    expect(region().queryByRole('button')).toBeNull();
  });

  it('should offer every linked computer, and only those that can take it', async () => {
    const six = ['A', 'B', 'C', 'D', 'E', 'F'].map(name => machine({ id: name, name }));
    six[3] = { ...six[3]!, state: 'offline' };
    six[4] = { ...six[4]!, state: 'version_mismatch' };
    await open({ machines: [...six, machine({ id: 'old', name: 'Old', state: 'unlinked' })] });
    await press('mainComputer.here.choose');

    const radios = dialog().getAllByRole<HTMLInputElement>('radio');
    expect(radios).toHaveLength(6);
    expect(radios.filter(({ disabled }) => disabled)).toEqual([radio(/^D/), radio(/^E/)]);
    expect(dialog().getByText('mainComputer.choose.offline')).toBeTruthy();
    expect(dialog().getByText('mainComputer.choose.version')).toBeTruthy();
  });

  it('should say what moves, what runs, and who has to be linked with the new one, before it asks', async () => {
    const helpers = ['m1', 'm2'].map(machineId => ({ machineId, sendIgnoredFiles: false }));
    const daemon = await open({ machines: [machine(), studio], o: { helpers }, answers: { [PROPOSE]: handover() } });
    await press('mainComputer.here.choose');
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: 'mainComputer.choose.pick' }).disabled).toBe(true);
    fireEvent.click(radio(/^MacBook/));

    for (const key of ['moves_text', 'stays', 'running_text', 'running_helpers', 'helpers_text', 'helpers_forget', 'both']) expect(dialog().getByText(`mainComputer.choose.${key}`)).toBeTruthy();
    expect(dialog().getByText('session.lead')).toBeTruthy();
    // The new main is no helper of itself.
    expect(dialog().getAllByRole('listitem').map(({ textContent }) => textContent)).toContain('Studio');
    expect(dialog().getAllByRole('listitem').map(({ textContent }) => textContent)).not.toContain('MacBook');
    expect(daemon.changes()).toEqual([]);

    await press('mainComputer.choose.submit', dialog());
    expect(daemon.changes()).toEqual([{ call: PROPOSE, body: { machineId: 'm1' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should keep the question open when it was refused', async () => {
    await open({ answers: { [PROPOSE]: failWith('conflict') } });
    await press('mainComputer.here.choose');
    fireEvent.click(radio(/^MacBook/));
    await press('mainComputer.choose.submit', dialog());

    expect(screen.getByText('mainComputer.choose.conflict')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('should only be read on another device', async () => {
    await open({ answers: { 'GET /api/auth/me': { device: {}, local: false } } });
    expect(region().queryByRole('button')).toBeNull();
    expect(region().getByText('mainComputer.only_pc')).toBeTruthy();
  });
});

describe('removing a project that another computer decides about', () => {
  const removal = () => screen.queryByRole('region', { name: 'projectSettings.remove.title' });

  it('should take away the copy here, and say that only this goes', async () => {
    const daemon = await open({ o: elsewhere, moves: [handover({ state: 'done' })], answers: { 'DELETE /api/projects/p1': { ok: true } } });
    expect(screen.getByRole('link', { name: 'projectSettings.nav.remove' })).toBeTruthy();
    expect(within(removal()!).getByText('projectSettings.remove.hint_copy')).toBeTruthy();

    await press('projectSettings.remove.action', within(removal()!));
    expect(dialog().getByText('projectSettings.remove.stays_copy')).toBeTruthy();
    await press('projectSettings.remove.action', dialog());
    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/projects/p1']);
  });

  it.each<[string, Parameters<typeof open>[0]]>([
    ['the other computer has not taken yet', { o: elsewhere, moves: [handover({ state: 'released' })] }],
    ['arrived and was not confirmed', { o: { main: { state: 'arrived', machineId: 'm1', epoch: 2 } } }],
    ['two computers claim', { o: { main: { state: 'conflict', machineId: 'm1', epoch: 2 } } }],
  ])('should not be offered for one that %s', async (_, o) => {
    await open(o);
    expect(removal()).toBeNull();
    expect(screen.queryByRole('link', { name: 'projectSettings.nav.remove' })).toBeNull();
  });
});

describe('a move that goes on', () => {
  const moving = { main: { state: 'moving', machineId: 'm1', epoch: 1 } } as const;

  it('should show what it waits for, and pause each of it', async () => {
    const waitsFor = [{ taskId: 't9', title: 'Checks', machineId: 'm2' }];
    const daemon = await open({ machines: [machine(), studio], o: moving, moves: [handover({ state: 'draining', waitsFor })], answers: { 'POST /api/sessions/s1/interrupt': { ok: true } } });
    expect(region().getByText('mainComputer.move.now.draining')).toBeTruthy();
    expect(region().getByText('mainComputer.move.here')).toBeTruthy();
    expect(region().getByText('mainComputer.move.there')).toBeTruthy();

    fireEvent.click(region().getAllByRole('button', { name: 'mainComputer.move.pause_name' })[0]!);
    await settle();
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/sessions/s1/interrupt']);
  });

  it('should show how much is there, and then that it cannot be stopped', async () => {
    const daemon = await open({ o: moving, moves: [handover({ state: 'copying', progress: { bytes: 25, total: 100 } })] });
    expect(region().getByRole<HTMLProgressElement>('progressbar', { name: 'mainComputer.move.progress' }).value).toBe(25);
    expect(region().getByRole('button', { name: 'mainComputer.move.stop' })).toBeTruthy();

    const given = handover({ state: 'released' });
    Object.assign(daemon.answers, linked([machine()], [given]));
    act(() => daemon.sendEvents(event(11, 'handover.updated', { handover: given })));
    await settle();
    expect(region().getByText('mainComputer.move.too_late')).toBeTruthy();
    expect(region().queryByRole('button', { name: 'mainComputer.move.stop' })).toBeNull();
  });

  it('should be stopped by the owner', async () => {
    const daemon = await open({ o: moving, moves: [handover({ state: 'copying' })], answers: { 'POST /api/handovers/h1/cancel': handover({ state: 'cancelled', problem: 'stopped' }) } });
    await press('mainComputer.move.stop');
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/handovers/h1/cancel']);
  });

  it('should say why it broke off and that this computer is still the main one', async () => {
    await open({ moves: [handover({ state: 'cancelled', problem: 'disconnected' })] });
    expect(region().getByText('mainComputer.broke.title')).toBeTruthy();
    expect(region().getByText(/problem\.disconnected mainComputer\.broke\.stays/)).toBeTruthy();

    await press('mainComputer.broke.again');
    expect(radio(/^MacBook/)).toBeTruthy();
  });
});

describe('a project whose main computer is another one', () => {
  it('should say so and offer nothing that is refused here', async () => {
    await open({ o: elsewhere });
    expect(region().getByText('MacBook')).toBeTruthy();
    expect(screen.getByText('mainComputer.strip.elsewhere')).toBeTruthy();
    expect(region().queryByRole('button', { name: 'mainComputer.elsewhere.recover' })).toBeNull();
    for (const name of ['linked.project.title', 'projectSettings.merge.title']) expect(screen.queryByRole('region', { name })).toBeNull();
  });

  it('should lead to unlinking first while the other one is only away', async () => {
    await open({ o: elsewhere, machines: [machine({ state: 'offline' })] });
    expect(region().getByText('mainComputer.elsewhere.lost_hint')).toBeTruthy();
    expect(region().queryByRole('button', { name: 'mainComputer.elsewhere.recover' })).toBeNull();
  });

  it('should take it back only with the name of the project, once the other one is unlinked', async () => {
    const daemon = await open({ o: elsewhere, machines: [machine({ state: 'unlinked' })], answers: { [RECOVER]: project() } });
    await press('mainComputer.elsewhere.recover');
    expect(dialog().getByText('mainComputer.recover.only')).toBeTruthy();
    expect(dialog().getByText('mainComputer.recover.lost')).toBeTruthy();
    const submit = () => dialog().getByRole<HTMLButtonElement>('button', { name: 'mainComputer.recover.submit' });
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'dem' } });
    expect(submit().disabled).toBe(true);
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'demo' } });
    fireEvent.submit(document.getElementById(submit().getAttribute('form')!)!);
    await settle();

    expect(daemon.changes()).toEqual([{ call: RECOVER, body: { name: 'demo' } }]);
  });
});

describe('a project that was given up and not taken yet', () => {
  const moves = [handover({ state: 'released' })];
  const recover = () => region().queryByRole('button', { name: 'mainComputer.elsewhere.recover' });

  it('should say to wait while the other computer is connected', async () => {
    await open({ o: elsewhere, moves });
    expect(region().getByText('mainComputer.given.wait')).toBeTruthy();
    expect(region().queryByText('mainComputer.elsewhere.lost')).toBeNull();
    expect(recover()).toBeNull();
  });

  it.each([
    ['offline', 'turn_on'],
    ['version_mismatch', 'update'],
  ] as const)('should name the normal way before the one for a computer that is gone (%s)', async (state, key) => {
    await open({ o: elsewhere, moves, machines: [machine({ state })] });
    const first = region().getByText(`mainComputer.given.${key}`);
    const last = region().getByText('mainComputer.elsewhere.lost');
    expect(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(recover()).toBeNull();
  });

  it('should still say what happened once the two are unlinked, and start nothing by itself', async () => {
    const daemon = await open({ o: elsewhere, moves, machines: [machine({ state: 'unlinked' })], answers: { [RECOVER]: project() } });
    expect(screen.getByText('mainComputer.strip.given_lost')).toBeTruthy();
    expect(region().getByText('mainComputer.given.lost')).toBeTruthy();
    expect(region().queryByRole('group', { name: 'mainComputer.move.to' })).toBeNull();
    expect(daemon.changes()).toEqual([]);

    await press('mainComputer.elsewhere.recover');
    expect(dialog().getByText('mainComputer.recover.only')).toBeTruthy();
  });

  it.each([
    ['connected', 'read_only_waits'],
    ['unlinked', 'read_only_lost'],
  ] as const)('should say in the chat why nothing can be written (%s)', async (state, key) => {
    const view = project(elsewhere);
    await openApp('/projects/p1', { ...linked([machine({ state })], moves), 'GET /api/overview': overview({ projects: [view] }), 'GET /api/projects/p1/snapshot': snapshot({ project: view }) });
    expect(screen.getByText(`mainComputer.${key}`)).toBeTruthy();
  });
});

it('should not let the chat of a copy be written to', async () => {
  const view = project(elsewhere);
  await openApp('/projects/p1', { ...linked([machine()]), 'GET /api/overview': overview({ projects: [view] }), 'GET /api/projects/p1/snapshot': snapshot({ project: view }) });

  expect(screen.getByText('mainComputer.read_only')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'composer.label' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'session.menu' })).toBeNull();
});
