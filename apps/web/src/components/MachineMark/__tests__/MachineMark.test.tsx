import type { MachineView, TaskView } from '@orc/contracts';
import { act, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { installDialog } from '../../../testing/dialog';
import { event, linked, machine, offer, overview, project, session, snapshot, T0, task } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';

beforeAll(installDialog);
beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mac = machine({ offer: offer() });
const view = project({ helpers: [{ machineId: 'm1', sendIgnoredFiles: false }] });
const there = task({ id: 't1', title: 'There', state: 'running', role: 'dev', machineId: 'm1', sessionId: 's2' });
const here = task({ id: 't2', title: 'Here', state: 'running', role: 'dev', sessionId: 's3' });
const sessions = [
  session(),
  session({ id: 's2', role: 'dev', taskId: 't1', runningTurn: { id: 'turn1', startedAt: T0 } as never }),
  session({ id: 's3', role: 'dev', taskId: 't2', runningTurn: { id: 'turn2', startedAt: T0 } as never }),
];
const gone = (seenAgo: number) => machine({ offer: offer(), state: 'offline', lastSeenAt: Date.now() - seenAgo });

const open = (path: string, machines: MachineView[] = [mac], tasks: TaskView[] = [there, here]) =>
  openApp(path, {
    ...linked(machines),
    'GET /api/overview': overview({ projects: [view], tasks, sessions }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view, tasks, sessions }),
    'GET /api/sessions/s2/timeline': { items: [], nextBefore: null, seq: 10 },
    'GET /api/sessions/s3/timeline': { items: [], nextBefore: null, seq: 10 },
    'GET /api/tasks/t1': { task: tasks[0], brief: '', acceptance: '', baseSha: null, submissionSummary: null, report: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [] },
    'GET /api/tasks/t2': { task: here, brief: '', acceptance: '', baseSha: null, submissionSummary: null, report: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [] },
  });
const card = (title: string) => within(screen.getByRole('link', { name: title }).closest('article')!);

describe('on the board', () => {
  it('should mark only what runs on another computer, and count the slots of the helpers', async () => {
    await open('/projects/p1/board');

    expect(card('There').getByText('MacBook')).toBeTruthy();
    expect(card('Here').queryByText('linked.task.on')).toBeNull();
    expect(screen.getByText(/board\.subtitle_helpers/)).toBeTruthy();
  });

  it('should say what happens next while a helper does not answer', async () => {
    const { daemon } = await open('/projects/p1/board', [gone(1000)]);
    expect(card('There').getByText('linked.task.on_silent')).toBeTruthy();
    expect(card('There').getByText('linked.task.silent_until')).toBeTruthy();

    // What it has handed in stays, so the task doesn't start anew.
    daemon.sendEvents(event(11, 'task.updated', { task: { ...there, headSha: 'a'.repeat(40) } }));
    await settle();
    expect(card('There').getByText('linked.task.silent_kept_until')).toBeTruthy();
  });

  it('should name no time once it is over', async () => {
    await open('/projects/p1/board', [gone(600_000)]);
    expect(card('There').getByText('linked.task.silent')).toBeTruthy();
  });

  it('should show that it is back as soon as it is', async () => {
    const { daemon } = await open('/projects/p1/board', [gone(1000)]);
    Object.assign(daemon.answers, linked([mac]));
    act(() => daemon.sendEvents(event(11, 'machine.updated', { machine: mac })));
    await settle();

    expect(card('There').getByText('linked.task.on')).toBeTruthy();
    expect(card('There').queryByText(/linked\.task\.silent/)).toBeNull();
  });
});

const panel = () => within(screen.getByRole('complementary', { name: 'workspace.panel' }));

describe('in the task', () => {
  it('should name the computer', async () => {
    await open('/projects/p1/board?task=t1');
    expect(panel().getByText('MacBook', { ignore: 'option' })).toBeTruthy();
  });

  it('should say what happens when it does not answer', async () => {
    await open('/projects/p1/board?task=t1', [gone(1000)]);
    expect(panel().getByText('linked.task.silent_until')).toBeTruthy();
  });
});

describe('in the chat of a worker', () => {
  it('should name the computer, also this one once the project has helpers', async () => {
    const first = await open('/projects/p1/sessions/s2');
    expect(panel().getByText('MacBook', { ignore: 'option' })).toBeTruthy();
    first.unmount();

    await open('/projects/p1/sessions/s3');
    expect(panel().getByText('linked.this_computer', { ignore: 'option' })).toBeTruthy();
  });

  it('should not claim that the agent works while its computer does not answer', async () => {
    await open('/projects/p1/sessions/s2', [gone(1000)]);
    // In the chat and with its task beside it.
    expect(screen.getAllByText('linked.task.silent_until')).toHaveLength(2);
    expect(screen.queryByText('session.live.thinking')).toBeNull();
  });
});
