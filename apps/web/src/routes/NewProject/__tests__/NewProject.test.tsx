import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { account, overview, project, role, scanned, setup } from '../../../testing/fixtures';

const bound = [{ accountId: 'a1', rank: 0, model: null }];

/** A later project: two steps, in the normal frame. */
const open = async ({ local = true, projects = [project()], accounts = [account()], answers = {} as Answers } = {}) =>
  openApp('/projects/new', {
    'GET /api/auth/me': { device: {}, local },
    'GET /api/overview': overview({ projects, accounts }),
    'POST /api/team-proposal/scan': scanned(),
    'POST /api/projects': project({ id: 'p2' }),
    'GET /api/projects/p1/roles': { roles: [role({ bindings: bound })] },
    'GET /api/projects/p2/roles': { roles: [role({ projectId: 'p2', bindings: bound })] },
    'PUT /api/projects/p2/roles/lead': {},
    ...answers,
  });

const click = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const toTeam = async (folder = 'C:/code/shop') => {
  type('setup.folder', folder);
  await click('setup.next');
};
const sent = (daemon: Awaited<ReturnType<typeof open>>['daemon']) => daemon.changes().filter(({ call }) => call !== 'POST /api/team-proposal/scan');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('NewProject', () => {
  it('should create nothing before the last button, copy the latest team unless told otherwise, and go to the chat', async () => {
    const { daemon, router } = await open();

    type('setup.name', ' Shop ');
    await toTeam();
    expect(sent(daemon)).toEqual([]);
    await click('setup.add');

    expect(sent(daemon)).toEqual([{ call: 'POST /api/projects', body: { rootPath: 'C:/code/shop', name: 'Shop', copyTeamFrom: 'p1' } }]);
    expect(router.state.location.pathname).toBe('/projects/p2');
    expect(router.state.location.state).toEqual({ focusComposer: true });
  });

  it('should say that a repository was found once the folder was read', async () => {
    await open();
    type('setup.folder', 'C:/code/shop');
    expect(screen.queryByText('setup.repository_found')).toBeNull();

    await click('setup.next');
    await click('setup.back');
    expect(screen.getByText('setup.repository_found')).toBeTruthy();

    type('setup.folder', 'C:/code/other');
    expect(screen.queryByText('setup.repository_found')).toBeNull();
  });

  it('should save the account that the owner chose for a role', async () => {
    const other = account({ id: 'a2', alias: 'Claude', provider: 'claude' });
    const { daemon, router } = await open({ accounts: [account(), other] });
    await toTeam();
    fireEvent.change(screen.getByLabelText('setup.team_step.account_of'), { target: { value: 'a2' } });
    await click('setup.add');

    // The Manager can't choose a model for itself, and the account it had stays as a fallback.
    expect(daemon.changes().at(-1)).toMatchObject({
      call: 'PUT /api/projects/p2/roles/lead',
      body: { bindings: [{ accountId: 'a2', rank: 0, model: null }, { accountId: 'a1', rank: 1, model: null }] },
    });
    expect(router.state.location.pathname).toBe('/projects/p2');
  });

  it('should continue to the team when the accounts could not be saved', async () => {
    const { router } = await open({
      answers: { 'GET /api/projects/p2/roles': { roles: [role({ projectId: 'p2' })] }, 'PUT /api/projects/p2/roles/lead': failWith('internal') },
    });
    await toTeam();
    await click('setup.add');

    expect(router.state.location.pathname).toBe('/projects/p2/team');
  });

  it('should continue to the team while a role has no account', async () => {
    const { daemon, router } = await open({ accounts: [], answers: { 'GET /api/projects/p2/roles': { roles: [role({ projectId: 'p2' })] } } });
    await toTeam();
    fireEvent.click(screen.getByRole('radio', { name: /^setup\.team_step\.standard/ }));
    await click('setup.add');

    expect(sent(daemon)).toEqual([{ call: 'POST /api/projects', body: { rootPath: 'C:/code/shop' } }]);
    expect(router.state.location.pathname).toBe('/projects/p2/team');
  });

  it('should say at the top what the PC lacks, in place of further steps', async () => {
    const program = { name: 'git', path: null, version: null, source: null, minVersion: null, status: 'missing', installUrl: 'https://git-scm.com', offer: null } as const;
    await open({ accounts: [], answers: { 'GET /api/setup': setup({ ready: false, programs: [program] }) } });

    expect(screen.getByRole('link', { name: 'setup.check_computer' }).getAttribute('href')).toBe('/settings/computer');
    expect(screen.getByRole('link', { name: 'setup.open_accounts' }).getAttribute('href')).toBe('/settings/accounts');
    expect(screen.queryByRole('list', { name: 'setup.steps.label' })).toBeNull();
  });

  it('should offer the repositories inside a folder that is none itself, and forget them once one is chosen', async () => {
    await open({ answers: { 'POST /api/team-proposal/scan': failWith('rule_broken', { reason: 'no_repository', repositories: ['C:/code/shop/web'] }) } });
    await toTeam();
    expect(screen.getByText('setup.problem.no_repository')).toBeTruthy();

    await click('C:/code/shop/web');
    expect((screen.getByLabelText('setup.folder') as HTMLInputElement).value).toBe('C:/code/shop/web');
    expect(screen.queryByText('setup.problem.no_repository')).toBeNull();
  });

  it('should return to the folder when adding it is refused', async () => {
    await open({ answers: { 'POST /api/projects': failWith('conflict') } });
    await toTeam();
    await click('setup.add');

    expect(screen.getByText('setup.problem.duplicate')).toBeTruthy();
    expect(screen.getByLabelText('setup.folder')).toBeTruthy();
  });

  it('should not blame the folder, which was read before, for another reason why adding it fails', async () => {
    await open({ answers: { 'POST /api/projects': failWith('not_found') } });
    await toTeam();
    await click('setup.add');

    expect(screen.getByText('errors.code.not_found')).toBeTruthy();
    expect(screen.queryByText('setup.problem.folder')).toBeNull();
    expect(screen.getByRole('button', { name: 'setup.add' })).toBeTruthy();
  });

  it('should take a path in quotes, as Windows copies it', async () => {
    const { daemon } = await open();
    await toTeam('"C:\\code\\shop" ');
    expect(daemon.changes()[0]?.body).toEqual({ rootPath: 'C:\\code\\shop' });
  });

  it('should add the folder MINION runs from only after a warning', async () => {
    let isFirst = true;
    const answer = () => {
      const refused = isFirst;
      isFirst = false;
      return refused ? failWith('rule_broken', { reason: 'runs_app', repositories: [] })() : project({ id: 'p2' });
    };
    const { daemon, router } = await open({ answers: { 'POST /api/projects': answer } });
    await toTeam();
    await click('setup.add');
    expect(screen.getByText('setup.problem.runs_app')).toBeTruthy();
    expect(sent(daemon)[0]?.body).not.toHaveProperty('acceptRunsApp');

    await click('setup.add_anyway');
    expect(sent(daemon)[1]?.body).toMatchObject({ rootPath: 'C:/code/shop', acceptRunsApp: true });
    expect(router.state.location.pathname).toBe('/projects/p2');
  });

  it('should offer no team to copy while there is no project', async () => {
    await open({ projects: [] });
    await toTeam();

    expect(screen.queryByRole('radio', { name: /^setup\.team_of/ })).toBeNull();
    expect((screen.getByRole('radio', { name: /^setup\.team_step\.standard/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('should say on a phone that projects are added on the PC', async () => {
    await open({ local: false });
    type('setup.folder', 'C:/code/shop');

    expect((screen.getByRole('button', { name: 'setup.next' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('setup.only_pc')).toBeTruthy();
  });
});
