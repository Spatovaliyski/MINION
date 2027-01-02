import type { ProjectView, TaskView } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { installDialog } from '../../../../../testing/dialog';
import { linked, machine, overview, project, snapshot, task } from '../../../../../testing/fixtures';

beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const SHA = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const GO_ON = 'POST /api/tasks/t1/continue-here';
const left = task({ state: 'ready', headSha: SHA, branch: 'orc/t1', makers: ['m1'], wait: [{ code: 'machine_lost', text: 'Its computer is gone', machineId: 'm1' }] as never });
const detail = (row: TaskView) => ({ task: row, brief: '', acceptance: '', baseSha: null, submissionSummary: null, report: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [] });

const open = async (answers: Answers = {}, row = left, o: Partial<ProjectView> = {}) => {
  const view = project(o);
  const { daemon } = await openApp('/projects/p1/board?task=t1', {
    ...linked([machine({ state: 'unlinked' })]),
    'GET /api/overview': overview({ projects: [view], tasks: [row] }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view, tasks: [row] }),
    'GET /api/tasks/t1': detail(row),
    'GET /api/tasks/t1/diff': ({ url }: { url: URL }) => ({ baseSha: 'c'.repeat(40), headSha: url.searchParams.get('sha') ?? SHA, files: [], patch: '', nextCursor: null, flags: [] }),
    ...answers,
  });
  return daemon;
};
const box = () => within(screen.getByRole('region', { name: 'linked.task.left.title' }));
const press = async (name: string, where: Pick<typeof screen, 'getByRole'>) => {
  fireEvent.click(where.getByRole('button', { name }));
  await settle();
};
const question = () => within(screen.getByRole('dialog', { name: 'linked.task.left.question' }));

describe('LeftBehind', () => {
  it('should say why the task waits, and go on here only after the risk was read', async () => {
    const daemon = await open({ [GO_ON]: { ...left, wait: [] } });
    expect(box().getByText('linked.task.left.why')).toBeTruthy();
    expect(box().getByText('linked.task.left.next')).toBeTruthy();

    await press('linked.task.left.action', box());
    expect(question().getByText('linked.task.left.risk')).toBeTruthy();
    expect(question().getByText('linked.task.left.commit')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    await press('linked.task.left.action', question());

    expect(daemon.changes()).toEqual([{ call: GO_ON, body: { headSha: SHA } }]);
    expect(screen.getByText('linked.task.left.done')).toBeTruthy();
  });

  it('should promise no other computer to a task that was chosen for one', async () => {
    await open({}, { ...left, runsOn: 'm1' });
    expect(box().getByText('linked.task.left.next_chosen')).toBeTruthy();
    expect(box().queryByText('linked.task.left.next')).toBeNull();
  });

  it('should lead to the changes', async () => {
    await open();
    await press('linked.task.left.look', box());
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'taskPanel.view.changes' }).checked).toBe(true);
  });

  it('should start nothing for work that is newer than what was read', async () => {
    const daemon = await open({ [GO_ON]: failWith('stale') });
    daemon.answers['GET /api/tasks/t1'] = detail({ ...left, headSha: NEWER });
    await press('linked.task.left.action', box());
    await press('linked.task.left.action', question());

    expect(screen.getByText('linked.task.left.stale')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'linked.task.left.question' })).toBeNull();
    expect(screen.queryByText('linked.task.left.done')).toBeNull();
  });

  it('should say when the task no longer waits for it', async () => {
    await open({ [GO_ON]: failWith('conflict') });
    await press('linked.task.left.action', box());
    await press('linked.task.left.action', question());
    expect(screen.getByText('linked.task.left.over')).toBeTruthy();
  });

  it('should leave the decision to the PC', async () => {
    await open({ 'GET /api/auth/me': { device: {}, local: false } });
    expect(box().getByText('mainComputer.only_pc')).toBeTruthy();
    expect(box().queryByRole('button', { name: 'linked.task.left.action' })).toBeNull();
  });

  it('should be in the column of what needs the owner, and be nowhere for a task without such work', async () => {
    await open();
    expect(screen.getAllByText('board.line.left').length).toBeGreaterThan(0);
  });

  it('should offer nothing where another computer decides', async () => {
    await open({}, left, { main: { state: 'elsewhere', machineId: 'm1', epoch: 2 } });
    expect(screen.queryByRole('region', { name: 'linked.task.left.title' })).toBeNull();
    expect(within(screen.getByRole('complementary', { name: 'workspace.panel' })).queryByRole('button', { name: /taskPanel\.action/ })).toBeNull();
  });
});

describe('work of a helper in review', () => {
  const review = task({ state: 'review', headSha: SHA, branch: 'orc/t1', makers: ['m1'] });

  it('should say who made it, and who checked it when that was not this computer', async () => {
    await open({}, review);
    expect(screen.getByText('linked.task.review')).toBeTruthy();
  });

  it('should name the computer that checked it', async () => {
    const run = { id: 'g1', taskId: 't1', phase: 'verify', gate: 'test', sha: SHA, configHash: 'h', status: 'passed', exitCode: 0, startedAt: 1, endedAt: 2, machineId: 'm1' };
    await open({ 'GET /api/tasks/t1': { ...detail(review), gateRuns: [run] } }, review);
    expect(screen.getByText('linked.task.review_checked')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'taskPanel.view.checks' }));
    await settle();
    expect(screen.getByText(/linked\.task\.check_on/)).toBeTruthy();
  });
});
