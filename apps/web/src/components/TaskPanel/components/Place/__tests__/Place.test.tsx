import type { ProjectView, TaskView } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { linked, machine, overview, project, snapshot, task } from '../../../../../testing/fixtures';
import { resetViewport, setViewport } from '../../../../../testing/viewport';

const CHANGE = 'PATCH /api/tasks/t1';
const helpers = [{ machineId: 'm1', sendIgnoredFiles: false }];
/** Nobody has begun with it. */
const waiting = { state: 'ready', sessionId: null, worktree: null, headSha: null } as const;

const open = async (o: Partial<TaskView> = {}, p: Partial<ProjectView> = { helpers }) => {
  const row = task({ ...waiting, ...o });
  const view = project(p);
  return openApp('/projects/p1/board?task=t1', {
    'GET /api/overview': overview({ projects: [view] }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view, tasks: [row] }),
    'GET /api/tasks/t1': {
      task: row, brief: 'b', acceptance: 'a', baseSha: null, submissionSummary: null, report: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [],
    },
    ...linked([machine({ id: 'm1', name: 'MacBook' })]),
    [CHANGE]: row,
  });
};
const panel = () => within(screen.queryByRole('dialog') ?? screen.getByRole('complementary', { name: 'workspace.panel' }));
const place = () => panel().queryByRole<HTMLSelectElement>('combobox', { name: 'linked.place.label' });
const toSettings = () => panel().queryByRole('link', { name: 'linked.place.to_settings' });

afterEach(() => {
  resetViewport();
  vi.unstubAllGlobals();
});

describe('Place', () => {
  it.each([1280, 390])('should change where a task runs while nobody has begun with it (%i wide)', async width => {
    setViewport(width);
    const { daemon } = await open({ runsOn: 'm1' });
    expect(place()!.value).toBe('m1');
    fireEvent.change(place()!, { target: { value: 'here' } });
    await settle();
    fireEvent.change(place()!, { target: { value: '' } });
    await settle();
    expect(daemon.changes()).toEqual([{ call: CHANGE, body: { runsOn: 'here' } }, { call: CHANGE, body: { runsOn: null } }]);
  });

  it.each([
    ['there', { state: 'running', machineId: 'm1' }, 'linked.place.begun'],
    ['here', { state: 'running', worktree: 'C:/work/t1' }, 'linked.place.begun_here'],
    ['there, by a computer that is gone', { makers: ['m1'], headSha: 'a'.repeat(40), wait: [{ code: 'machine_lost', text: 'Gone', until: null }] }, 'linked.place.begun'],
  ] as const)('should say why it stays once it has begun %s', async (_, o, why) => {
    await open(o as unknown as Partial<TaskView>);
    expect(place()!.disabled).toBe(true);
    expect(panel().getByText(why)).toBeTruthy();
  });

  it('should be nothing without a linked computer, and for a task that is over', async () => {
    await open({}, {});
    expect(place()).toBeNull();
    expect(toSettings()).toBeNull();
  });

  it('should lead to the choice of the project when that one keeps the task waiting', async () => {
    const { router } = await open({ wait: [{ code: 'machine_choice', text: 'Waits for a linked computer', until: null }] }, { runsOn: 'helpers' });
    expect(panel().getByText('Waits for a linked computer')).toBeTruthy();
    fireEvent.click(toSettings()!);
    await settle();
    expect(router.state.location).toMatchObject({ pathname: '/projects/p1/settings', hash: '#helpers' });
  });
});
