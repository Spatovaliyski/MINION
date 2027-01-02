import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { event, gateRun, overview, project, session, snapshot, T0, task } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';
import { resetViewport, setViewport } from '../../../testing/viewport';

const goal = (id: string, o: Parameters<typeof task>[0] = {}) => task({ id, title: `Task ${id}`, goalId: 'g1', ...o });
const open = (change: Parameters<typeof snapshot>[0]) => {
  const own = { project: project({ goalId: 'g1' }), ...change };
  const { tasks = [], approvals = [], questions = [], sessions = [session()], gateRuns = [] } = own;
  return openApp('/projects/p1', {
    'GET /api/overview': overview({ projects: [own.project], tasks: tasks.filter(({ state }) => state !== 'merged'), approvals, questions, sessions, gateRuns }),
    'GET /api/projects/p1/snapshot': snapshot(own),
  });
};
const card = () => within(screen.getByRole('region', { name: 'plan.label' }));
const line = (title: string) => card().getByText(title).closest('a')!;

beforeEach(installLayout);
afterEach(() => {
  resetViewport();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AgentsPanel', () => {
  it('should name agents and checks that go on together, each with its state, its time and the way to its task', async () => {
    const { router } = await open({
      tasks: [goal('a', { state: 'running' }), goal('b', { state: 'verifying' }), goal('c')],
      gateRuns: [gateRun({ taskId: 'b' })],
    });

    expect(card().getByRole('status').textContent).toBe('plan.going.agents, plan.going.checks');
    // A screen reader doesn't hear the clock.
    expect(card().getByRole('status').textContent).not.toContain('plan.since');
    for (const [title, text] of [['Task a', 'plan.step.working'], ['Task b', 'plan.step.checking_now']] as const) {
      expect(line(title).textContent).toContain(text);
      expect(line(title).textContent).toContain('plan.since');
      expect(line(title).querySelector('.spin')).toBeTruthy();
    }
    expect(line('Task c').querySelector('.spin')).toBeNull();
    expect(line('Task c').textContent).not.toContain('plan.since');

    fireEvent.click(line('Task b'));
    await settle();
    expect(router.state.location.search).toBe('?task=b');
  });

  it('should not move for tasks that only wait', async () => {
    await open({ tasks: [goal('a')] });

    expect(card().getByRole('status').textContent).toBe('plan.waiting');
    expect(document.querySelector('.spin')).toBeNull();
    // Nothing runs, which is true here.
    expect(screen.getByText('composer.hint.idle_lead')).toBeTruthy();
  });

  it('should say what it is for while nothing is planned', async () => {
    await open({});
    expect(screen.queryByRole('region', { name: 'plan.label' })).toBeNull();
    expect(screen.getByText('plan.empty')).toBeTruthy();
  });

  it('should follow what happens, say when all is done and go away with the next goal', async () => {
    const { daemon } = await open({ tasks: [goal('a', { state: 'merging' })] });
    act(() => daemon.sendEvents(event(11, 'task.updated', { task: goal('a', { state: 'merged', stateSince: T0 }) })));
    await settle();
    expect(card().getByRole('status').textContent).toBe('plan.finished');

    act(() => daemon.sendEvents(event(12, 'project.updated', { project: project({ goalId: 'g2' }) })));
    await settle();
    expect(screen.queryByRole('region', { name: 'plan.label' })).toBeNull();
  });

  it('should show the steps of every agent, unfolded while only a few work', async () => {
    const todo = (turnId: string) => ({ turnId, steps: [{ text: `Done by ${turnId}`, state: 'done' as const }, { text: `Next of ${turnId}`, state: 'doing' as const }] });
    const agents = (...ids: string[]) => ({
      tasks: ids.map(id => goal(id, { state: 'running', sessionId: `s-${id}` })),
      sessions: [session(), ...ids.map(id => session({ id: `s-${id}`, taskId: id, role: 'frontend', runningTurn: { id: `turn-${id}`, startedAt: T0 }, todo: todo(`turn-${id}`) }))],
    });
    const { unmount } = await open(agents('a', 'b'));
    const steps = () => screen.queryAllByRole('list', { name: 'todo.title' });
    expect(steps().map(list => within(list).getAllByRole('listitem').map(item => item.textContent))).toEqual([
      ['todo.state.done Done by turn-a', 'todo.state.doing Next of turn-a'],
      ['todo.state.done Done by turn-b', 'todo.state.doing Next of turn-b'],
    ]);
    fireEvent.click(card().getAllByRole('button', { name: 'plan.steps_of' })[0]!);
    expect(steps()).toHaveLength(1);

    unmount();
    await open(agents('a', 'b', 'c', 'd'));
    expect(steps()).toHaveLength(0);
    expect(card().getAllByRole('button', { name: 'plan.steps_of' })).toHaveLength(4);
  });
});

describe('WorkLine', () => {
  const data = { tasks: [goal('a', { state: 'running' })] };
  const line = () => screen.queryByRole('button', { name: /plan\.going\.agents/ });

  it('should leave the room to the chat while the panel shows the agents', async () => {
    await open(data);
    expect(line()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'workspace.toggle_panel' }));
    expect(screen.queryByRole('region', { name: 'plan.label' })).toBeNull();
    fireEvent.click(line()!);
    expect(line()).toBeNull();
    expect(card().getByText('Task a')).toBeTruthy();
  });

  it('should leave it to the cards to say that only the owner is needed', async () => {
    setViewport(390);
    await open({ tasks: [goal('a', { state: 'needs_owner' })] });
    expect(screen.queryByTitle('plan.show')).toBeNull();
  });

  it('should open the agents over the chat on a phone', async () => {
    setViewport(390);
    await open(data);
    fireEvent.click(line()!);
    expect(within(screen.getByRole('dialog')).getByText('Task a')).toBeTruthy();
  });
});
