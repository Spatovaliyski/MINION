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
const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'composer.ask.label' });
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
const choose = async (value: string) => {
  fireEvent.change(picker(), { target: { value } });
  await settle();
};
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AskPicker', () => {
  it('should offer the Manager, every other role, and the agents at work', async () => {
    await setup();

    expect(picker().value).toBe('lead');
    expect(within(picker()).getAllByRole<HTMLOptionElement>('option').map(option => option.value)).toEqual(['lead', 'role:frontend', 'role:tests', 'task:t1']);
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

  it('should open its list on a key that would choose the next one at once', async () => {
    await setup();
    const select = picker();
    const showPicker = vi.fn();
    let isOpen = false;
    Object.assign(select, { showPicker, matches: () => isOpen });

    // `fireEvent` returns false when the browser's own reaction was prevented.
    expect(fireEvent.keyDown(select, { key: 'ArrowDown' })).toBe(false);
    expect(fireEvent.keyDown(select, { key: 't' })).toBe(false);
    expect(showPicker).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(select, { key: 'Tab' })).toBe(true);
    isOpen = true;
    expect(fireEvent.keyDown(select, { key: 'ArrowDown' })).toBe(true);
    expect(showPicker).toHaveBeenCalledTimes(2);
  });

  it('should lead to the conversation of an agent at work', async () => {
    const { router } = await setup();
    await choose('task:t1');

    expect(router.state.location.pathname).toBe('/projects/p1/sessions/s2');
    expect(picker().value).toBe('task:t1');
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
    expect(picker().value).toBe('lead');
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
