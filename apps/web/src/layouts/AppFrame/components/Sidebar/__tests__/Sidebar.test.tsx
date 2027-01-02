import { DIRECT_ROLE } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { type Answers } from '../../../../../testing/daemon';
import { approval, event, overview, project, session, snapshot, T0, task } from '../../../../../testing/fixtures';
import { setViewport } from '../../../../../testing/viewport';

const worker = session({ id: 's2', taskId: 't1', role: 'frontend', title: 'Build the login form' });
const old = session({ id: 's9', taskId: 't9', role: 'tests', title: 'Old tests', endedAt: T0, archivedAt: T0 });
const data = overview({
  projects: [project(), project({ id: 'p2', name: 'second', progress: { merged: 0, total: 0 } })],
  sessions: [session({ runningTurn: { id: 'turn1', startedAt: T0 } }), worker],
  tasks: [task({ state: 'running', sessionId: 's2' })],
});

const setup = (answers: Answers = {}) =>
  openApp('/projects/p1', {
    'GET /api/overview': data,
    'GET /api/projects/p1/sessions': ({ url }: { url: URL }) => ({ sessions: url.searchParams.get('archived') === 'true' ? [old] : [session()] }),
    'GET /api/projects/p2/sessions': { sessions: [] },
    ...answers,
  });
const nav = () => within(screen.getByRole('navigation', { name: 'sidebar.projects' }));

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Sidebar', () => {
  it('should list projects with their lead, its progress and the workers with their state', async () => {
    await setup();

    expect(nav().getByRole('button', { name: /demo/ }).textContent).toContain('3/7');
    const lead = nav().getByRole('link', { name: /session\.lead/ });
    expect(within(lead).getByTitle('sidebar.working')).toBeTruthy();
    const row = nav().getByRole('link', { name: /Build the login form/ });
    expect(row.textContent).toContain('task.status.working');
    expect(row.textContent).toContain('frontend: Build the login form');
  });

  it('should unfold only the project on screen, and any other on request', async () => {
    await setup();
    const second = nav().getByRole('button', { name: /second/ });
    expect(second.getAttribute('aria-expanded')).toBe('false');
    expect(second.textContent).toContain('sidebar.manager.idle');
    expect(nav().queryByRole('link', { name: 'sidebar.start_lead' })).toBeNull();

    fireEvent.click(second);

    expect(nav().getByRole('link', { name: 'sidebar.start_lead' }).getAttribute('href')).toBe('/projects/p2');
  });

  it('should say when a worker waits for the owner', async () => {
    const { daemon } = await setup();

    act(() => daemon.sendEvents(event(11, 'approval.created', { approval: approval({ taskId: 't1' }) })));
    await settle();

    expect(nav().getByText('task.status.needs_you')).toBeTruthy();
  });

  it('should show for each project whether its Manager works, waits or needs the owner', async () => {
    const waiting = project({ id: 'p2', name: 'second', leadWait: [{ code: 'slots', text: 'Managers of other projects are at work', until: null }] });
    const { daemon } = await setup({ 'GET /api/overview': { ...data, projects: [project(), waiting] } });
    const second = () => nav().getByRole('button', { name: /second/ });

    expect(within(second()).getByTitle('session.state.waiting')).toBeTruthy();
    expect(second().textContent).not.toContain('sidebar.needs_you');

    // What waits for the owner counts before what the Manager waits for.
    act(() => daemon.sendEvents(event(11, 'approval.created', { approval: approval({ projectId: 'p2' }) }, { projectId: 'p2' })));
    await settle();
    expect(second().textContent).toContain('sidebar.needs_you');

    // Unfolded, the Manager's own line says it.
    fireEvent.click(second());
    expect(second().textContent).not.toContain('sidebar.needs_you');
    expect(nav().getByRole('link', { name: /sidebar\.start_lead/ }).textContent).toContain('sidebar.needs_you');
  });

  it.each([
    ['a role that reports to the owner works on a task', { tasks: [task({ projectId: 'p2', state: 'running', reportsToOwner: true })] }],
    [
      'a role the owner asked answers',
      { sessions: [session({ id: 's5', projectId: 'p2', role: 'writer', runningTurn: { id: 'turn2', startedAt: T0 } })] },
    ],
  ])('should not call a folded project idle while %s', async (_, change) => {
    await setup({ 'GET /api/overview': { ...data, ...change } });
    const second = nav().getByRole('button', { name: /second/ });

    expect(within(second).getByTitle('plan.going.agents')).toBeTruthy();
    expect(second.textContent).not.toContain('sidebar.manager.idle');
  });

  it('should size only the dots of a row, not the actions they open', async () => {
    await setup();
    const dots = nav().getByRole('button', { name: 'sidebar.session_actions' });

    fireEvent.click(dots);

    expect(dots.classList).toContain('menu-button');
    expect(screen.getByRole('menuitem', { name: 'sidebar.archive' }).classList).not.toContain('menu-button');
  });

  it('should remove a project from its right-click menu after asking, and stay on the page of another one', async () => {
    const { daemon, router } = await setup({ 'DELETE /api/projects/p2': { ok: true } });

    fireEvent.contextMenu(nav().getByRole('button', { name: /second/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'projectSettings.remove.action' }));
    expect(screen.getByText('projectSettings.remove.stays')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'projectSettings.remove.action' }));
    await settle();

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/projects/p2' }]);
    expect(router.state.location.pathname).toBe('/projects/p1');
    act(() => daemon.sendEvents(event(11, 'project.removed', { projectId: 'p2' }, { projectId: 'p2' })));
    await settle();
    expect(nav().queryByRole('button', { name: /second/ })).toBeNull();
  });

  it('should rename a project where its name stands, and keep the old name on Escape', async () => {
    const { daemon } = await setup({ 'PATCH /api/projects/p2': { ok: true } });
    const field = () => nav().getByRole<HTMLInputElement>('textbox', { name: 'sidebar.rename_field' });
    const rename = (name: string, key: string) => {
      fireEvent.contextMenu(nav().getByRole('button', { name: /second/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.rename' }));
      expect(document.activeElement).toBe(field());
      fireEvent.change(field(), { target: { value: name } });
      fireEvent.keyDown(field(), { key });
    };

    rename('Other', 'Escape');
    rename('  ', 'Enter');
    await settle();
    expect(daemon.changes()).toEqual([]);

    rename(' Shop ', 'Enter');
    await settle();
    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/projects/p2', body: { name: 'Shop' } }]);
    expect(nav().queryByRole('textbox')).toBeNull();
  });

  it('should lead to the settings of a project', async () => {
    const { router } = await setup();
    fireEvent.contextMenu(nav().getByRole('button', { name: /second/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.settings' }));
    await settle();
    expect(router.state.location.pathname).toBe('/projects/p2/settings');
  });

  it('should go to another project when the one on screen is removed', async () => {
    const { router } = await setup({ 'DELETE /api/projects/p1': { ok: true } });

    fireEvent.contextMenu(nav().getByRole('button', { name: /demo/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'projectSettings.remove.action' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'projectSettings.remove.action' }));
    await settle();

    expect(router.state.location.pathname).toBe('/projects/p2');
  });

  it('should leave the brain to its tab in the top bar', async () => {
    await setup();

    expect(within(screen.getByRole('navigation', { name: 'workspace.sections' })).getByRole('link', { name: 'brain.nav' }).getAttribute('href')).toBe('/projects/p1/brain');
    expect(within(screen.getByRole('complementary', { name: 'workspace.sidebar' })).queryByRole('link', { name: /brain/ })).toBeNull();
  });

  it('should filter by title and find archived sessions too', async () => {
    const { daemon } = await setup();
    daemon.calls.length = 0;

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Old' } });
    await settle(400);

    expect(nav().queryByText('Build the login form')).toBeNull();
    expect(nav().queryByText('second')).toBeNull();
    expect(nav().getByRole('link', { name: /Old tests/ }).getAttribute('href')).toBe('/projects/p1/sessions/s9');
    expect(daemon.calls.filter(({ call }) => call === 'GET /api/projects/p1/sessions')).toHaveLength(2);
  });

  it('should show an archived session only when it is looked for, and restore it', async () => {
    const { daemon } = await setup({ 'PATCH /api/sessions/s9': old });
    expect(nav().queryByText('Old tests')).toBeNull();
    expect(nav().queryByText('sidebar.earlier')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Old' } });
    await settle(400);
    const row = nav().getByText('Old tests').closest('li')!;
    expect(row.textContent).toContain('sidebar.archived');
    fireEvent.click(within(row).getByRole('button', { name: 'sidebar.session_actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.restore' }));
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/sessions/s9', body: { archived: false } }]);
  });

  describe('starting a chat over', () => {
    const startOver = (name = 'session.new_chat') => nav().getByRole('button', { name });
    const sure = async (name = 'session.new_chat') => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
      await settle();
    };

    it('should ask, then start a new one and put the cursor in its message box, from any page', async () => {
      const { daemon, router } = await setup({ 'POST /api/projects/p1/lead/new-session': { ok: true } });
      await act(() => router.navigate('/projects/p1/board'));
      await settle();

      fireEvent.click(startOver());
      expect(screen.getByText('session.new_chat_hint')).toBeTruthy();
      expect(daemon.changes()).toEqual([]);
      await sure();

      expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/projects/p1/lead/new-session']);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(router.state.location.pathname).toBe('/projects/p1');
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'composer.label' }));
      // The page it was started from is still one step back.
      await act(() => router.navigate(-1));
      expect(router.state.location.pathname).toBe('/projects/p1/board');
    });

    it('should do it for a project that is not on screen', async () => {
      const sessions = [session(), session({ id: 's5', projectId: 'p2' })];
      const { daemon, router } = await setup({ 'GET /api/overview': { ...data, sessions }, 'GET /api/projects/p2/snapshot': snapshot({ project: project({ id: 'p2', name: 'second' }), sessions: sessions.slice(1) }), 'POST /api/projects/p2/lead/new-session': { ok: true } });
      fireEvent.click(nav().getByRole('button', { name: /^second/ }));
      await settle();

      fireEvent.click(nav().getAllByRole('button', { name: 'session.new_chat' })[1]!);
      await sure();

      expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/projects/p2/lead/new-session']);
      expect(router.state.location.pathname).toBe('/projects/p2');
    });

    it('should be there for the chat of an agent without a team', async () => {
      const sessions = [session({ role: DIRECT_ROLE })];
      await setup({ 'GET /api/overview': { ...data, projects: [project({ mode: 'direct' })], sessions } });
      expect(startOver('session.new_direct_chat')).toBeTruthy();
      expect(nav().queryByRole('button', { name: 'session.new_chat' })).toBeNull();
    });

    it.each([
      ['there is no chat yet', { sessions: [] }],
      ['another computer decides', { projects: [project({ main: { state: 'elsewhere', machineId: 'm1', epoch: 2 } })] }],
    ])('should not be there while %s', async (_, change) => {
      await setup({ 'GET /api/overview': { ...data, ...change } });
      expect(nav().queryByRole('button', { name: 'session.new_chat' })).toBeNull();
    });

    it('should leave the message box in sight on a phone, also where the address stays the same', async () => {
      setViewport(375);
      await setup({ 'POST /api/projects/p1/lead/new-session': { ok: true } });
      fireEvent.click(screen.getByRole('button', { name: 'workspace.projects' }));
      fireEvent.click(startOver());
      const question = screen.getAllByRole('dialog').at(-1)!;
      fireEvent.click(within(question).getByRole('button', { name: 'session.new_chat' }));
      await settle();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('should sum up the computer while the side panel does not show the workstation', async () => {
    await setup({ 'GET /api/projects/p1/snapshot': snapshot() });
    const side = () => within(screen.getByRole('complementary', { name: 'workspace.sidebar' }));
    expect(side().getByTitle('workspace.open_workstation').textContent).toContain('LYCCE');

    fireEvent.click(side().getByTitle('workspace.open_workstation'));

    // The panel says all of it.
    expect(side().queryByTitle('workspace.open_workstation')).toBeNull();
    expect(screen.getByRole('radio', { name: 'sidePanel.workstation' })).toHaveProperty('checked', true);
  });

  describe('small', () => {
    beforeEach(() => window.localStorage.setItem('minion.sidebar-hidden', 'true'));

    it('should show each project with its name, its letters and whose move it is', async () => {
      const { daemon } = await setup();

      expect(nav().getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/projects/p1', '/projects/p2']);
      expect(nav().getByRole('link', { name: /demo/ }).getAttribute('aria-current')).toBe('true');
      const second = () => nav().getByRole('link', { name: /second/ });
      expect(second().title).toBe('second');
      expect(second().textContent).toBe('SEsecond');

      act(() => daemon.sendEvents(event(11, 'approval.created', { approval: approval({ projectId: 'p2' }) }, { projectId: 'p2' })));
      await settle();

      expect(within(second()).getByTitle('sidebar.needs_you')).toBeTruthy();
    });

    it('should name every icon and give it a tooltip', async () => {
      await setup();
      const side = within(screen.getByRole('complementary', { name: 'workspace.sidebar' }));

      ['sidebar.new_goal', 'sidebar.settings'].forEach(name => expect(side.getByRole('link', { name }).title).toBe(name));
      ['sidebar.search', 'shortcuts.title'].forEach(name => expect(side.getByRole('button', { name }).title).toBe(name));
    });

    it('should open and put the focus into the field when searching', async () => {
      await setup();

      fireEvent.click(screen.getByRole('button', { name: 'sidebar.search' }));

      expect(document.activeElement).toBe(screen.getByRole('searchbox'));
      expect(window.localStorage.getItem('minion.sidebar-hidden')).toBe('false');
    });

    it('should not be small in the drawer of a phone', async () => {
      setViewport(375);
      await setup();

      fireEvent.click(screen.getByRole('button', { name: 'workspace.projects' }));

      expect(screen.getByRole('searchbox')).toBeTruthy();
    });
  });

  it('should be a drawer on a phone that closes when a session is chosen', async () => {
    setViewport(375);
    const { router } = await setup({ 'GET /api/sessions/s2/timeline': { items: [], nextBefore: null, seq: 10 } });
    expect(screen.queryByRole('searchbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'workspace.projects' }));
    fireEvent.click(nav().getByRole('link', { name: /Build the login form/ }));
    await settle();

    expect(router.state.location.pathname).toBe('/projects/p1/sessions/s2');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
