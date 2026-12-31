import type { CloneView } from '@orc/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { account, overview, project, role, setup } from '../../../testing/fixtures';

const bound = [{ accountId: 'a1', rank: 0, model: null }];
const CHECK = 'POST /api/projects/check';
const clone = (o: Partial<CloneView> = {}): CloneView => ({ id: 'c1', folder: 'C:/code/tea', address: 'https://example.com/me/tea.git', parent: 'C:/code', name: 'tea', state: 'cloning', phase: 'receiving', percent: 40, problem: null, ...o });

const open = async ({ local = true, projects = [project()], accounts = [account()], answers = {} as Answers } = {}) =>
  openApp('/projects/new', {
    'GET /api/auth/me': { device: {}, local },
    'GET /api/overview': overview({ projects, accounts }),
    'GET /api/clone': { clone: null, parent: 'C:/code' },
    [CHECK]: ({ body }: { body: unknown }) => ({ rootPath: (body as { rootPath: string }).rootPath, branch: 'main' }),
    'POST /api/projects': project({ id: 'p2' }),
    'GET /api/projects/p2/roles': { roles: [role({ projectId: 'p2', bindings: bound })] },
    'PUT /api/projects/p2/roles/lead': {},
    ...answers,
  });

const click = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Longer than the page waits after the last key. */
const choose = async (folder = 'C:/code/shop') => {
  type('setup.folder', folder);
  await settle(600);
};
const sent = (daemon: Awaited<ReturnType<typeof open>>['daemon']) => daemon.changes().filter(({ call }) => call !== CHECK);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('NewProject', () => {
  it('should say what it found without a press, and open the project with the latest team', async () => {
    const { daemon, router } = await open();
    expect(screen.queryByRole('button', { name: 'setup.open' })).toBeNull();

    await choose();
    expect(screen.getByText('setup.repository_found')).toBeTruthy();
    expect(sent(daemon)).toEqual([]);
    type('setup.name', ' Shop ');
    await click('setup.open');

    expect(sent(daemon)).toEqual([{ call: 'POST /api/projects', body: { rootPath: 'C:/code/shop', name: 'Shop', copyTeamFrom: 'p1' } }]);
    expect(router.state.location.pathname).toBe('/projects/p2');
    expect(router.state.location.state).toEqual({ focusComposer: true });
  });

  it('should ask about a folder once, and not while it is typed', async () => {
    const { daemon } = await open();
    type('setup.folder', 'C:/code/sh');
    await choose();
    expect(daemon.changes()).toEqual([{ call: CHECK, body: { rootPath: 'C:/code/shop' } }]);

    type('setup.folder', 'C:/code/other');
    expect(screen.queryByText('setup.repository_found')).toBeNull();
  });

  it('should begin with the standard team when that is chosen, and give it the account', async () => {
    const { daemon } = await open({ answers: { 'GET /api/projects/p2/roles': { roles: [role({ projectId: 'p2' })] } } });
    await choose();
    type('setup.team', '');
    await click('setup.open');

    expect(sent(daemon)).toMatchObject([
      { call: 'POST /api/projects', body: { rootPath: 'C:/code/shop' } },
      { call: 'PUT /api/projects/p2/roles/lead', body: { bindings: [{ accountId: 'a1', rank: 0, model: null }] } },
    ]);
    expect(sent(daemon)[0]!.body).not.toHaveProperty('copyTeamFrom');
  });

  it('should go to the chat without an account too, which says what to do', async () => {
    const { daemon, router } = await open({ accounts: [], projects: [] });
    expect(screen.queryByLabelText('setup.team')).toBeNull();
    await choose();
    await click('setup.open');

    expect(sent(daemon)).toEqual([{ call: 'POST /api/projects', body: { rootPath: 'C:/code/shop' } }]);
    expect(router.state.location.pathname).toBe('/projects/p2');
  });

  it('should say at the top what the PC lacks', async () => {
    const program = { name: 'git', path: null, version: null, source: null, minVersion: null, status: 'missing', installUrl: 'https://git-scm.com', offer: null } as const;
    await open({ accounts: [], answers: { 'GET /api/setup': setup({ ready: false, programs: [program] }) } });

    expect(screen.getByRole('link', { name: 'setup.check_computer' }).getAttribute('href')).toBe('/settings/computer');
    expect(screen.getByRole('link', { name: 'setup.open_accounts' }).getAttribute('href')).toBe('/settings/accounts');
  });

  it('should offer the repositories inside a folder that is none itself, and forget them once one is chosen', async () => {
    await open({ answers: { [CHECK]: failWith('rule_broken', { reason: 'no_repository', repositories: ['C:/code/shop/web'] }) } });
    await choose();
    expect(screen.getByText('setup.problem.no_repository')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'setup.make_repository' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'setup.open' })).toBeNull();

    await click('C:/code/shop/web');
    expect((screen.getByLabelText('setup.folder') as HTMLInputElement).value).toBe('C:/code/shop/web');
    expect(screen.queryByText('setup.problem.no_repository')).toBeNull();
  });

  it('should let the owner correct a branch that is not there', async () => {
    await open({ answers: { [CHECK]: failWith('rule_broken', { reason: 'no_branch', repositories: [] }) } });
    await choose();

    expect(screen.getByText('setup.problem.no_branch')).toBeTruthy();
    expect(screen.getByLabelText('setup.branch').getAttribute('aria-invalid')).toBe('true');
  });

  it('should keep what was found when adding it fails for another reason', async () => {
    await open({ answers: { 'POST /api/projects': failWith('not_found') } });
    await choose();
    await click('setup.open');

    expect(screen.getByText('errors.code.not_found')).toBeTruthy();
    expect(screen.queryByText('setup.problem.folder')).toBeNull();
    expect(screen.getByRole('button', { name: 'setup.open' })).toBeTruthy();
  });

  it('should take a path in quotes, as Windows copies it', async () => {
    const { daemon } = await open();
    await choose('"C:\\code\\shop" ');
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
    await choose();
    await click('setup.open');
    expect(screen.getByText('setup.problem.runs_app')).toBeTruthy();
    expect(sent(daemon)[0]?.body).not.toHaveProperty('acceptRunsApp');

    await click('setup.add_anyway');
    expect(sent(daemon)[1]?.body).toMatchObject({ rootPath: 'C:/code/shop', acceptRunsApp: true });
    expect(router.state.location.pathname).toBe('/projects/p2');
  });

  it('should say on a phone that projects are added on the PC', async () => {
    await open({ local: false });
    expect((screen.getByLabelText('setup.folder') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('setup.clone.address') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('setup.only_pc')).toBeTruthy();
  });

  it('should ask where a clone goes only once there is an address, and open it when it is there', async () => {
    const { daemon, router } = await open({ answers: { 'POST /api/clone': clone(), 'DELETE /api/clone/c1': { ok: true } } });
    expect(screen.queryByLabelText('setup.clone.parent')).toBeNull();
    type('setup.clone.address', 'https://example.com/me/tea.git');
    expect((screen.getByLabelText('setup.clone.parent') as HTMLInputElement).value).toBe('C:/code');

    await click('setup.clone.start');
    expect(sent(daemon)).toEqual([{ call: 'POST /api/clone', body: { address: 'https://example.com/me/tea.git', parent: 'C:/code', name: 'tea' } }]);
    expect(screen.getByRole('progressbar', { name: 'setup.clone.progress' }).getAttribute('value')).toBe('40');

    daemon.answers['GET /api/clone'] = { clone: clone({ state: 'done', percent: null }), parent: 'C:/code' };
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p2'), { timeout: 5000 });
    expect(sent(daemon).find(({ call }) => call === 'POST /api/projects')?.body).toEqual({ rootPath: 'C:/code/tea', copyTeamFrom: 'p1' });
  });

  it('should ask for another name where the folder is taken', async () => {
    await open({ answers: { 'POST /api/clone': failWith('conflict', { reason: 'exists', detail: null }) } });
    type('setup.clone.address', 'https://example.com/me/tea.git');
    expect(screen.queryByLabelText('setup.clone.name')).toBeNull();

    await click('setup.clone.start');
    expect(screen.getByText('setup.clone.problem.exists')).toBeTruthy();
    expect((screen.getByLabelText('setup.clone.name') as HTMLInputElement).value).toBe('tea');
  });
});
