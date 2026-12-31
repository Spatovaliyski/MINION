import type { Role } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import type { Answers } from '../../../../../testing/daemon';
import { event, message, overview, project, session, snapshot, task, T0 } from '../../../../../testing/fixtures';

const role = (name: string, title: string): Role => ({ projectId: 'p1', name, title, access: name === 'lead' ? 'read' : 'write', instructions: '', bindings: [], reportsTo: 'lead', contacts: [], active: true });
const worker = session({ id: 's2', taskId: 't1', role: 'frontend', title: 'Build the login form' });
const views = {
  roles: [role('frontend', 'Frontend'), role('lead', 'Manager'), role('tests', 'Tester')],
  sessions: [session(), worker],
  // The second one has nobody at work.
  tasks: [task({ state: 'running', sessionId: 's2' }), task({ id: 't2', title: 'Later' })],
};
const EMPTY = { items: [], nextBefore: null, seq: 10 };
const SEND = 'POST /api/projects/p1/messages';

const setup = (address = '/projects/p1', answers: Answers = {}) =>
  openApp(address, { 'GET /api/projects/p1/snapshot': snapshot(views), 'GET /api/overview': overview({ sessions: views.sessions, tasks: views.tasks }), [SEND]: message(), 'GET /api/sessions/s2/timeline': EMPTY, 'GET /api/sessions/s5/timeline': EMPTY, ...answers });
const picker = () => screen.getByRole<HTMLButtonElement>('button', { name: /^composer\.ask\./ });
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
const PLACES: Record<string, number> = { lead: 0, 'role:frontend': 1, 'role:tests': 2, 'task:t1': 3 };
const options = () => screen.getAllByRole('menuitemradio');
const choose = async (to: string) => {
  fireEvent.click(picker());
  fireEvent.click(options()[PLACES[to]!]!);
  await settle();
};
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AskPicker', () => {
  it('should offer the Manager, every other role, and the agents at work', async () => {
    await setup();

    fireEvent.click(picker());
    const rowsOf = (group: string) => within(screen.getByRole('group', { name: group })).getAllByRole('menuitemradio');
    const shown = (row: HTMLElement) => [row.textContent, row.getAttribute('aria-label'), row.getAttribute('aria-checked')];
    expect(rowsOf('composer.ask.team').map(shown)).toEqual([
      ['Manager', 'composer.ask.lead', 'true'],
      ['Frontend', 'composer.ask.role', 'false'],
      ['Tester', 'composer.ask.role', 'false'],
    ]);
    // The mark of its state, then the task and whose it is.
    expect(rowsOf('composer.ask.at_work').map(shown)).toEqual([['task.status.workingBuild the login formFrontend', 'composer.ask.worker', 'false']]);
    const [atWork] = rowsOf('composer.ask.at_work');
    expect(atWork!.title).toBe('Build the login form');
    expect(document.getElementById(atWork!.getAttribute('aria-describedby')!)!.textContent).toBe('task.status.working');
  });

  it('should have no group for agents at work while nobody works on a task', async () => {
    await setup('/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ ...views, sessions: [session()] }) });

    fireEvent.click(picker());

    expect(screen.getByRole('group', { name: 'composer.ask.team' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'composer.ask.at_work' })).toBeNull();
    expect(screen.queryByText('composer.ask.at_work')).toBeNull();
  });

  it.each([
    ['the Manager', '/projects/p1', 'Manager', 'composer.ask.lead'],
    ['a role', '/projects/p1/roles/tests', 'Tester', 'composer.ask.role'],
    ['an agent at work', '/projects/p1/sessions/s2', 'Frontend', 'composer.ask.worker'],
  ])('should name only the role of %s, outside the box that is typed in', async (_who, address, name, label) => {
    await setup(address);

    expect(picker().textContent).toBe(name);
    expect(picker().getAttribute('aria-label')).toBe(label);
    const box = input().closest('form')!;
    expect(box.contains(picker())).toBe(false);
    expect(within(box).queryByText(/composer\.ask/)).toBeNull();
  });

  it('should open the conversation with a role that has none yet and write to it', async () => {
    const { daemon, router } = await setup();

    await choose('role:tests');
    expect(router.state.location.pathname).toBe('/projects/p1/roles/tests');
    expect(heading()).toBe('Tester');
    expect(screen.getByText('session.empty_role')).toBeTruthy();
    expect(screen.getByText('composer.hint.idle_role')).toBeTruthy();
    expect(document.activeElement).toBe(input());

    fireEvent.change(input(), { target: { value: 'What is tested?' } });
    fireEvent.click(screen.getByRole('button', { name: 'composer.send' }));
    await settle();
    expect(daemon.changes()).toMatchObject([{ call: SEND, body: { to: 'role:tests', body: 'What is tested?', mode: 'queue' } }]);
  });

  it('should take unsent text along, but never over other unsent text', async () => {
    await setup();
    fireEvent.change(input(), { target: { value: 'Which colour?' } });

    await choose('role:tests');
    expect(input().value).toBe('Which colour?');
    await choose('lead');
    expect(input().value).toBe('Which colour?');

    await choose('role:tests');
    await choose('role:frontend');
    fireEvent.change(input(), { target: { value: 'Another question' } });
    await choose('lead');
    fireEvent.change(input(), { target: { value: 'A goal' } });
    await choose('role:frontend');
    fireEvent.change(input(), { target: { value: 'For the frontend' } });
    await choose('lead');
    expect(input().value).toBe('For the frontend');
  });

  it('should not take text along that is on its way to somebody else', async () => {
    let arrive = (_: unknown) => {};
    await setup('/projects/p1', { [SEND]: () => new Promise(resolve => (arrive = resolve)) });
    fireEvent.change(input(), { target: { value: 'For the Manager' } });
    fireEvent.click(screen.getByRole('button', { name: 'composer.send' }));
    await settle();
    expect(picker().disabled).toBe(true);

    await act(async () => arrive(message()));
    await settle();
    expect(picker().disabled).toBe(false);
    await choose('role:tests');
    expect(input().value).toBe('');
  });

  it('should only open its list on an arrow key, and stay when the same one is chosen', async () => {
    const { router } = await setup('/projects/p1/roles/tests');
    fireEvent.keyDown(picker(), { key: 'ArrowDown' });
    expect(options()).toHaveLength(4);
    expect(router.state.location.pathname).toBe('/projects/p1/roles/tests');

    fireEvent.click(options()[PLACES['role:tests']!]!);
    await settle();
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    expect(router.state.location.pathname).toBe('/projects/p1/roles/tests');
  });

  it('should lead to the conversation of an agent at work', async () => {
    const { router } = await setup();
    await choose('task:t1');

    expect(router.state.location.pathname).toBe('/projects/p1/sessions/s2');
    expect(picker().textContent).toBe('Frontend');
  });
});

describe('the conversation with a role', () => {
  const open = session({ id: 's5', role: 'tests', title: 'What is tested?', createdAt: T0 + 5 });
  const withRole = (o: Parameters<typeof project>[0] = {}) => ({
    'GET /api/projects/p1/snapshot': snapshot({ ...views, project: project(o), sessions: [...views.sessions, open] }),
    'GET /api/overview': overview({ projects: [project(o)], sessions: [...views.sessions, open], tasks: views.tasks }),
  });

  it('should not be taken for the one with the Manager', async () => {
    await setup('/projects/p1', withRole());

    expect(heading()).toBe('Manager');
    expect(picker().textContent).toBe('Manager');
    const nav = within(screen.getByRole('navigation', { name: 'sidebar.projects' }));
    const row = nav.getByRole('link', { name: /tests/i });
    expect(row.getAttribute('href')).toBe('/projects/p1/roles/tests');
    // The row has room for the role only, so its first message is shown on hover.
    expect(within(row).getByTitle('tests: What is tested?')).toBeTruthy();
    expect(nav.getByRole('link', { name: /^Manager/ }).getAttribute('href')).toBe('/projects/p1');
  });

  it('should call a renamed Manager by its name, in the side bar too', async () => {
    const roles = [role('lead', 'PonyTail123'), role('tests', 'Tester')];
    await setup('/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ ...views, roles }) });

    expect(heading()).toBe('PonyTail123');
    expect(within(screen.getByRole('navigation', { name: 'sidebar.projects' })).getByRole('link', { name: /^PonyTail123/ })).toBeTruthy();
  });

  it('should say when it is paused, without pausing the Manager, and resume it', async () => {
    const { daemon } = await setup('/projects/p1/roles/tests', { ...withRole(), 'POST /api/projects/p1/roles/tests/resume': project() });
    expect(screen.queryByText('session.live.paused')).toBeNull();

    const chat = { role: 'tests', title: 'Tests', pausedReason: 'Stopped by you', wait: [] };
    act(() => daemon.sendEvents(event(11, 'role.chat', { projectId: 'p1', chat })));
    await settle();
    expect(screen.getByText('session.live.paused')).toBeTruthy();
    const nav = within(screen.getByRole('navigation', { name: 'sidebar.projects' }));
    expect(nav.getByRole('link', { name: /Tests/ }).textContent).toContain('sidebar.manager.paused');
    expect(nav.getByRole('link', { name: /^Manager/ }).textContent).not.toContain('sidebar.manager.paused');

    fireEvent.click(screen.getByRole('button', { name: 'session.resume' }));
    await settle();
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/projects/p1/roles/tests/resume']);
    act(() => daemon.sendEvents(event(12, 'role.chat', { projectId: 'p1', chat: { ...chat, pausedReason: null } })));
    await settle();
    expect(screen.queryByText('session.live.paused')).toBeNull();
  });

  it('should start over on request', async () => {
    const { daemon } = await setup('/projects/p1/roles/tests', { ...withRole(), 'POST /api/projects/p1/roles/tests/new-session': { ok: true } });

    fireEvent.click(screen.getByRole('button', { name: 'session.menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'session.new_role_chat' }));
    expect(screen.getByText('session.new_role_chat_hint')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'session.new_role_chat' }));
    await settle();

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/projects/p1/roles/tests/new-session']);
  });

  it('should not be found for a role that the project does not have', async () => {
    await setup('/projects/p1/roles/nobody');

    expect(screen.getByText('session.not_found')).toBeTruthy();
  });
});
