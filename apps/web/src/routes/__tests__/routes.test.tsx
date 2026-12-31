import type { SetupView } from '@orc/contracts';
import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../testing/app';
import { failWith } from '../../testing/daemon';
import { account, event, hold, overview, project, question, role, scanned, setup, snapshot, system, task } from '../../testing/fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole('button', { name });

describe('routes', () => {
  it('should lead from the start page to the first project', async () => {
    const { router } = await openApp('/');

    expect(router.state.location.pathname).toBe('/projects/p1');
    expect(screen.getByText('session.empty_lead')).toBeTruthy();
  });

  it('should say when a page does not exist, without asking the PC', async () => {
    const { daemon } = await openApp('/nope');

    expect(screen.getByText('common.not_found')).toBeTruthy();
    expect(daemon.calls).toEqual([]);
  });

  it('should say when a project does not exist', async () => {
    await openApp('/projects/gone');
    expect(screen.getByText('session.not_found')).toBeTruthy();
  });

  it('should ask to pair when the device has no cookie', async () => {
    const { router, daemon } = await openApp('/', { 'GET /api/overview': failWith('unauthorized') });

    expect(router.state.location.pathname).toBe('/pair');
    expect(screen.getByText('pair.how_phone')).toBeTruthy();
    expect(daemon.sockets()).toHaveLength(0);
  });

  it('should explain an unreachable PC and open once it answers', async () => {
    const { daemon } = await openApp('/', { 'GET /api/overview': () => new Response('', { status: 502 }) });
    expect(screen.getByText('connection.first_load_failed')).toBeTruthy();

    daemon.answers['GET /api/overview'] = overview();
    fireEvent.click(button('connection.try_again'));
    await settle();

    expect(screen.getByText('session.empty_lead')).toBeTruthy();
  });

  it('should keep the page and say so when the PC goes away', async () => {
    const { daemon } = await openApp('/');
    daemon.answers['GET /api/auth/me'] = () => new Response('', { status: 502 });

    act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));
    await settle();

    expect(screen.getByText('connection.offline_banner')).toBeTruthy();
    expect(screen.getByText('session.empty_lead')).toBeTruthy();
    expect(screen.getByText('composer.offline')).toBeTruthy();
  });
});

describe('needs you', () => {
  it('should appear with a hold and release it', async () => {
    const { daemon } = await openApp('/', { 'POST /api/holds/h1/release': { ok: true } });
    expect(screen.queryByText('needs.strip')).toBeNull();

    act(() => daemon.sendEvents(event(11, 'hold.created', { hold: hold() })));
    await settle();
    fireEvent.click(button('needs.open'));
    fireEvent.click(button('needs.release'));
    await settle();
    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/holds/h1/release' }]);

    act(() => daemon.sendEvents(event(12, 'hold.released', { holdId: 'h1', by: 'owner' })));
    await settle();
    expect(screen.queryByText('needs.strip')).toBeNull();
    expect(screen.getByText('needs.empty')).toBeTruthy();
  });

  it('should send a suggested answer', async () => {
    const { daemon } = await openApp('/', { 'GET /api/overview': overview({ questions: [question()] }), 'POST /api/questions/q1/answer': question({ answer: 'SQLite' }) });

    fireEvent.click(button('needs.open'));
    fireEvent.click(button('SQLite'));
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'POST /api/questions/q1/answer', body: { chosen: ['SQLite'] } }]);
  });

  it('should try a failed task again with advice, and ask before cancelling one', async () => {
    const failed = task({ state: 'needs_owner', lastError: 'Tests fail' });
    const { daemon } = await openApp('/', { 'GET /api/overview': overview({ tasks: [failed] }), 'POST /api/tasks/t1/actions': failed });
    fireEvent.click(button('needs.open'));
    expect(screen.getByText('Tests fail')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('needs.advice'), { target: { value: 'Use port 0' } });
    fireEvent.click(button('needs.try_again'));
    await settle();
    fireEvent.click(button('needs.cancel_task'));
    expect(daemon.changes()).toHaveLength(1);
    fireEvent.click(button('needs.cancel_task'));
    await settle();

    expect(daemon.changes().map(({ body }) => body)).toEqual([{ action: 'resolve', message: 'Use port 0' }, { action: 'cancel' }]);
  });

  it('should warn about a full disk in the strip and in the rail', async () => {
    const block = { code: 'resources' as const, text: 'Disk below 10 GB', until: null };
    await openApp('/', { 'GET /api/system': system({ diskFree: 5.9 * 1024 ** 3, resourceBlock: block }) });

    expect(screen.getByText('needs.strip')).toBeTruthy();
    expect(screen.getByText('rail.resources_paused')).toBeTruthy();
  });
});

describe('first run', () => {
  const program = (name: string, status: string) => ({ name, path: null, version: '2.51.0', source: 'system', minVersion: null, status, installUrl: `https://example.com/${name}`, offer: null });
  const empty = {
    'GET /api/overview': overview({ projects: [], sessions: [], accounts: [account()] }),
    'GET /api/setup': setup({ programs: [program('git', 'ok'), program('claude', 'missing'), program('codex', 'ok')] as SetupView['programs'] }),
    'GET /api/auth/me': { device: {}, local: true },
    'POST /api/team-proposal/scan': scanned(),
    'GET /api/projects/p1/roles': { roles: [role()] },
    'PUT /api/projects/p1/roles/lead': {},
  };
  const next = async (name = 'setup.next') => {
    fireEvent.click(button(name));
    await settle();
  };
  const toTeam = async (folder: string) => {
    await next();
    await next();
    fireEvent.change(screen.getByLabelText('setup.folder'), { target: { value: folder } });
    await next();
  };

  it('should lead through the four steps and add the first project with its accounts', async () => {
    const { daemon, router } = await openApp('/', { ...empty, 'POST /api/projects': project() });
    expect(screen.getByRole('heading', { level: 1, name: 'setup.steps.computer.title' })).toBeTruthy();
    // The agents come with the account.
    expect(screen.queryByRole('link', { name: 'setup.get' })).toBeNull();

    await toTeam(' C:/code/demo ');
    expect(screen.getByRole('heading', { level: 1, name: 'setup.steps.team.title' })).toBeTruthy();
    await next('setup.add');

    expect(daemon.changes()).toEqual([
      { call: 'POST /api/team-proposal/scan', body: { rootPath: 'C:/code/demo' } },
      { call: 'POST /api/projects', body: { rootPath: 'C:/code/demo' } },
      { call: 'PUT /api/projects/p1/roles/lead', body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null }] } },
    ]);
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('should stay where Back led when the folder is read only afterwards', async () => {
    let finish: (value: unknown) => void = () => {};
    await openApp('/', { ...empty, 'POST /api/team-proposal/scan': () => new Promise(resolve => (finish = resolve)) });
    await toTeam('C:/code/demo');
    await next('setup.back');

    await act(async () => finish(scanned()));
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'setup.steps.account.title_done' })).toBeTruthy();
  });

  it('should not come back to the list of a first commit that was made after Back', async () => {
    let finish: (value: unknown) => void = () => {};
    await openApp('/', {
      ...empty,
      'POST /api/team-proposal/scan': failWith('rule_broken', { reason: 'no_repository', repositories: [] }),
      'POST /api/first-commit/preview': { folder: 'C:/code/demo', fingerprint: 'abc', files: { count: 1, bytes: 1, paths: ['app.js'] }, leftOut: [] },
      'POST /api/first-commit': () => new Promise(resolve => (finish = resolve)),
    });
    await toTeam('C:/code/demo');
    await next('setup.make_repository');
    await next('setup.commit.confirm');
    await next('setup.back');
    await act(async () => finish({ ok: true }));
    await settle();
    await next();

    expect(screen.queryByRole('group', { name: 'setup.commit.title' })).toBeNull();
    expect(button('setup.next')).toBeTruthy();
  });

  it('should stay until the accounts are saved, also when the new project is listed before', async () => {
    let finish: (value: unknown) => void = () => {};
    const { daemon, router } = await openApp('/', { ...empty, 'POST /api/projects': project(), 'PUT /api/projects/p1/roles/lead': () => new Promise(resolve => (finish = resolve)) });
    await toTeam('C:/code/demo');
    await next('setup.add');

    act(() => daemon.sendEvents(event(11, 'project.created', { project: project() })));
    await settle();
    expect(router.state.location.pathname).toBe('/');
    // The project being added is no team to copy, and there is nothing to go back from.
    expect(screen.queryByRole('radio', { name: /^setup\.team_of/ })).toBeNull();
    expect((button('setup.back') as HTMLButtonElement).disabled).toBe(true);

    await act(async () => finish({}));
    await settle();
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it.each([
    ['invalid', 'setup.problem.folder'],
    ['not_found', 'setup.problem.folder'],
  ] as const)('should explain a %s folder beside the field', async (code, message) => {
    await openApp('/', { ...empty, 'POST /api/team-proposal/scan': failWith(code) });

    await toTeam('C:/nope');

    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText('secret detail')).toBeNull();
  });
});

describe('projects over the stream', () => {
  it('should open a new project before its event has arrived', async () => {
    const { router } = await openApp('/', { 'GET /api/projects/p2/snapshot': snapshot({ project: project({ id: 'p2', name: 'second' }), sessions: [], leadSessionId: null }) });

    await act(() => router.navigate('/projects/p2'));
    await settle();

    expect(screen.queryByText('session.not_found')).toBeNull();
    expect(screen.getByText('session.empty_lead')).toBeTruthy();
  });

  it('should say that the open project was removed', async () => {
    const { daemon } = await openApp('/projects/p1');

    act(() => daemon.sendEvents(event(11, 'project.removed', { projectId: 'p1' })));
    await settle();

    expect(screen.getByText('session.not_found')).toBeTruthy();
  });
});
