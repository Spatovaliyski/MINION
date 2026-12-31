import { libraryRole, type ProjectScan, type ProposedRole, type RouteResponse, type TeamProposal } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { account as accountView, overview, project, role } from '../../../testing/fixtures';

const scan = (o: Partial<ProjectScan> = {}): ProjectScan => ({
  size: 'small',
  files: 12,
  codeFiles: 9,
  languages: [{ language: 'typescript', files: 9 }],
  frameworks: ['React'],
  traits: ['ui'],
  features: [],
  featureCount: 0,
  intro: null,
  ...o,
});
const account = { id: 'c1', alias: 'Claude Work', provider: 'claude' as const, auth: 'subscription' as const };
const scanned = (o: Partial<RouteResponse<'scanFolder'>> = {}): RouteResponse<'scanFolder'> => ({ scan: scan(), branch: 'main', earlierRoles: [], account, noAccount: null, asking: null, ...o });
const fromLibrary = (name: string, o: Partial<ProposedRole> = {}): ProposedRole => {
  const { title, access, instructions } = libraryRole(name)!;
  return { name, title, access, instructions, why: `Why ${name}.`, library: name, added: null, ...o };
};
const keeper: ProposedRole = { name: 'bee-keeper', title: 'Bee Keeper', access: 'write', instructions: 'Keep bees.', why: 'There are bees.', library: null, added: null };
const proposal = (o: Partial<TeamProposal> = {}): TeamProposal => ({
  source: 'agent',
  roles: [fromLibrary('lead'), fromLibrary('designer'), fromLibrary('developer', { instructions: 'Build it.\n\nUse tabs.', added: 'Use tabs.' }), keeper],
  account,
  problem: null,
  ...o,
});

const open = async (answers: Answers = {}) => {
  const app = await openApp('/projects/new', {
    'GET /api/overview': overview({ projects: [project()], accounts: [accountView()] }),
    'GET /api/projects/p1/roles': { roles: [role({ bindings: [{ accountId: 'a1', rank: 0, model: null }] })] },
    'PUT /api/projects/p2/roles/lead': {},
    'POST /api/team-proposal/scan': scanned(),
    'POST /api/team-proposal': proposal(),
    'DELETE /api/team-proposal': { ok: true },
    'POST /api/projects': project({ id: 'p2' }),
    'GET /api/projects/p2/roles': { roles: [role({ projectId: 'p2' })] },
    ...answers,
  });
  fireEvent.change(screen.getByLabelText('setup.folder'), { target: { value: 'C:/code/shop' } });
  return app;
};
const click = async (name: string, within_: Pick<typeof screen, 'getByRole'> = screen) => {
  fireEvent.click(within_.getByRole('button', { name }));
  await settle();
};
/** To the last step, where the team is chosen. */
const toTeam = () => click('setup.next');
/** A press on the choice, which opens the suggestion. An arrow key passing by would not. */
const suggest = async () => {
  if (!screen.queryByRole('radio', { name: /^proposal\.suggest/ })) await toTeam();
  fireEvent.click(screen.getByRole('radio', { name: /^proposal\.suggest/ }), { detail: 1 });
  await settle();
};
const rows = () => within(screen.getByRole('list', { name: 'proposal.roles' })).getAllByRole('listitem').map(item => within(item));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SuggestTeam', () => {
  it('should ask no agent before the owner says so, and name the account first', async () => {
    const { daemon } = await open();
    await suggest();

    expect(daemon.changes()).toEqual([{ call: 'POST /api/team-proposal/scan', body: { rootPath: 'C:/code/shop' } }]);
    expect(screen.getByText('proposal.quota')).toBeTruthy();
    expect(screen.getByText('TypeScript (9)')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('proposal.goal'), { target: { value: ' Sell tea ' } });
    await click('proposal.ask');
    expect(daemon.changes().at(-1)).toEqual({ call: 'POST /api/team-proposal', body: { rootPath: 'C:/code/shop', goal: 'Sell tea', accountId: 'c1' } });
  });

  it('should add the project with exactly what the owner kept and changed', async () => {
    const { daemon, router } = await open();
    await suggest();
    await click('proposal.ask');

    const [lead, designer, developer] = rows();
    expect((lead!.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(designer!.getByRole('checkbox'));
    fireEvent.change(developer!.getByLabelText('proposal.role_title'), { target: { value: 'Builder' } });
    fireEvent.click(developer!.getByRole('button', { name: 'proposal.show_instructions_of' }));
    fireEvent.change(developer!.getByLabelText('proposal.instructions'), { target: { value: 'Build it.' } });
    // The box is about words that are in there.
    expect(developer!.queryByText('proposal.added')).toBeNull();
    fireEvent.click(rows()[3]!.getByRole('checkbox'));

    await click('proposal.add_role');
    fireEvent.change(screen.getByLabelText('proposal.library.search'), { target: { value: 'reviews code' } });
    fireEvent.click(screen.getByRole('button', { name: /^Code Reviewer/ }));
    await click('proposal.use');
    expect(daemon.changes().some(({ call }) => call === 'POST /api/projects')).toBe(false);
    expect(screen.getByText('Manager, Builder, Code Reviewer')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'proposal.chosen' }));

    await click('setup.add');
    const sent = daemon.changes().find(({ call }) => call === 'POST /api/projects');
    const plain = ({ name, title, access, instructions }: ProposedRole) => ({ name, title, access, instructions });
    expect(sent).toEqual({
      call: 'POST /api/projects',
      body: {
        rootPath: 'C:/code/shop',
        team: [plain(fromLibrary('lead')), { name: 'developer', title: 'Builder', access: 'write', instructions: 'Build it.' }, plain(fromLibrary('code-reviewer'))],
      },
    });
    // The only account does the work of every role that was added without one.
    expect(daemon.changes().at(-1)).toMatchObject({ call: 'PUT /api/projects/p2/roles/lead', body: { bindings: [{ accountId: 'a1', rank: 0, model: null }] } });
    expect(router.state.location.pathname).toBe('/projects/p2');
  });

  it('should show what the agent wrote itself without a click', async () => {
    await open();
    await suggest();
    await click('proposal.ask');

    const [lead, , developer, own] = rows();
    expect(lead!.queryByText('proposal.not_library')).toBeNull();
    expect(lead!.queryByLabelText('proposal.instructions')).toBeNull();
    expect(developer!.getByText('Use tabs.')).toBeTruthy();
    expect(own!.getByText('proposal.not_library')).toBeTruthy();
    expect((own!.getByLabelText('proposal.instructions') as HTMLTextAreaElement).value).toBe('Keep bees.');
    expect(own!.getByText('team.access.write')).toBeTruthy();
  });

  it('should say so when the agent gave no team, and offer the one from the scan', async () => {
    await open({
      'POST /api/team-proposal': proposal({ source: 'scan', roles: [fromLibrary('lead'), fromLibrary('developer')], problem: { reason: 'limit', text: 'Resets at 14:00' } }),
    });
    await suggest();
    await click('proposal.ask');

    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText('proposal.problem.limit')).toBeTruthy();
    expect(alert.getByText('Resets at 14:00')).toBeTruthy();
    await click('proposal.use');
    expect(screen.getByText('Manager, Developer')).toBeTruthy();
  });

  it('should still suggest a team without any account', async () => {
    const { daemon } = await open({ 'POST /api/team-proposal/scan': scanned({ account: null, noAccount: 'No account is signed in' }) });
    await suggest();

    expect(screen.queryByRole('button', { name: 'proposal.ask' })).toBeNull();
    expect(screen.getByText('proposal.no_account')).toBeTruthy();
    await click('proposal.from_scan');
    expect(daemon.changes().at(-1)?.body).toEqual({ rootPath: 'C:/code/shop', accountId: null });
  });

  it('should need a goal when there is no code', async () => {
    await open({ 'POST /api/team-proposal/scan': scanned({ scan: scan({ size: 'empty', codeFiles: 0 }) }) });
    await suggest();

    const ask = screen.getByRole('button', { name: 'proposal.ask' }) as HTMLButtonElement;
    expect(ask.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('proposal.goal_empty'), { target: { value: 'A game' } });
    expect(ask.disabled).toBe(false);
  });

  it('should let the owner stop the agent, and stop it when nobody waits any more', async () => {
    let finish: (answer: TeamProposal) => void = () => {};
    const { daemon } = await open({ 'POST /api/team-proposal': () => new Promise(resolve => (finish = resolve)) });
    const stops = () => daemon.changes().filter(({ call }) => call === 'DELETE /api/team-proposal').length;
    await suggest();
    await click('proposal.ask');
    expect(screen.getByText('proposal.asking')).toBeTruthy();

    await click('proposal.stop');
    expect(stops()).toBe(1);
    await act(async () => finish(proposal({ source: 'scan', problem: { reason: 'stopped', text: null } })));
    await settle();
    expect(screen.getByText('proposal.problem.stopped')).toBeTruthy();

    await click('proposal.back');
    await click('proposal.ask');
    await click('common.close');
    expect(stops()).toBe(2);
    await act(async () => finish(proposal()));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should not let a second click on the same place stop the question', async () => {
    const { daemon } = await open({ 'POST /api/team-proposal': () => new Promise(() => {}) });
    await suggest();
    const ask = screen.getByRole('button', { name: 'proposal.ask' }) as HTMLButtonElement;
    fireEvent.click(ask);
    fireEvent.click(ask);
    await settle();

    expect(ask.isConnected && ask.disabled).toBe(true);
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/team-proposal/scan', 'POST /api/team-proposal']);
    expect(document.activeElement?.textContent).toContain('proposal.asking');
  });

  it('should keep the answer, the changes and the goal when it is closed', async () => {
    let answer = proposal();
    const { daemon } = await open({ 'POST /api/team-proposal': () => answer });
    await suggest();
    fireEvent.change(screen.getByLabelText('proposal.goal'), { target: { value: 'Sell tea' } });
    await click('proposal.ask');
    fireEvent.click(rows()[1]!.getByRole('checkbox'));
    await click('common.close');

    const calls = daemon.changes().length;
    await click('proposal.resume');
    expect((rows()[1]!.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    await click('proposal.back');
    expect((screen.getByLabelText('proposal.goal') as HTMLTextAreaElement).value).toBe('Sell tea');
    await click('proposal.forward');
    expect(rows()).toHaveLength(4);
    expect(daemon.changes()).toHaveLength(calls);

    // A question that was stopped takes nothing away either.
    await click('proposal.back');
    answer = proposal({ source: 'scan', roles: [fromLibrary('lead')], problem: { reason: 'stopped', text: null } });
    await click('proposal.ask');
    await click('proposal.forward');
    expect(rows()).toHaveLength(4);
  });

  it('should show when the confirmed team is no longer the one in the suggestion', async () => {
    await open();
    await suggest();
    await click('proposal.ask');
    await click('proposal.use');
    expect(screen.queryByText('proposal.unconfirmed')).toBeNull();

    await click('proposal.change');
    fireEvent.click(rows()[1]!.getByRole('checkbox'));
    await click('proposal.back');
    await click('common.close');
    expect(screen.getByText('proposal.unconfirmed')).toBeTruthy();

    await click('proposal.change');
    expect((rows()[1]!.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    await click('proposal.use');
    expect(screen.queryByText('proposal.unconfirmed')).toBeNull();
    expect(screen.getByText('Manager, Developer, Bee Keeper')).toBeTruthy();
  });

  it('should show a question from before the page was loaded, and stop it', async () => {
    const { daemon } = await open({ 'POST /api/team-proposal/scan': scanned({ asking: account }) });
    await suggest();
    const ask = () => screen.getByRole('button', { name: 'proposal.ask' }) as HTMLButtonElement;
    expect(screen.getByText('proposal.elsewhere')).toBeTruthy();
    expect(ask().disabled).toBe(true);

    await click('proposal.stop');
    expect(daemon.changes().at(-1)?.call).toBe('DELETE /api/team-proposal');
    expect(screen.queryByText('proposal.elsewhere')).toBeNull();
    expect(ask().disabled).toBe(false);
  });

  it('should offer to stop a question that was asked elsewhere in the meantime', async () => {
    await open({ 'POST /api/team-proposal': failWith('busy', account) });
    await suggest();
    await click('proposal.ask');
    expect(screen.getByText('proposal.elsewhere')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'proposal.stop' })).toBeTruthy();
  });

  it('should say what a question to an API key costs, and show the words of the README', async () => {
    await open({ 'POST /api/team-proposal/scan': scanned({ scan: scan({ intro: 'Sells tea.' }), account: { ...account, auth: 'api_key' } }) });
    await suggest();
    expect(screen.getByText('proposal.billed')).toBeTruthy();
    expect(screen.queryByText('proposal.quota')).toBeNull();
    expect(screen.getByText('Sells tea.')).toBeTruthy();
  });

  it('should say what becomes of the roles from before', async () => {
    const earlier = (name: string, title: string, hasTasks: boolean) => ({ name, title, hasTasks });
    const earlierRoles = [earlier('developer', 'Old Developer', true), earlier('business-analyst', 'Old Analyst', true), earlier('tester', 'Old Tester', false), earlier('designer', 'Old Designer', false)];
    await open({ 'POST /api/team-proposal/scan': scanned({ earlierRoles }) });
    await suggest();
    await click('proposal.ask');
    expect(screen.getByText('proposal.stay')).toBeTruthy();
    expect(screen.getByText('proposal.go')).toBeTruthy();
  });

  it('should say why a team can not be used', async () => {
    const roles = [fromLibrary('lead'), ...Array.from({ length: 20 }, (_, n) => ({ ...keeper, name: `keeper-${n}`, title: `Keeper ${n}` }))];
    await open({ 'POST /api/team-proposal': proposal({ roles }) });
    await suggest();
    await click('proposal.ask');
    const use = () => screen.getByRole('button', { name: 'proposal.use' }) as HTMLButtonElement;
    const reason = () => document.getElementById(use().getAttribute('aria-describedby') ?? '')?.textContent;
    expect(use().disabled).toBe(true);
    expect(reason()).toBe('proposal.too_many');

    fireEvent.click(rows()[1]!.getByRole('checkbox'));
    expect(use().disabled).toBe(false);
    fireEvent.change(rows()[2]!.getByLabelText('proposal.role_title'), { target: { value: ' ' } });
    expect(reason()).toBe('proposal.missing_titles');
    expect(rows()[2]!.getByText('proposal.title_missing')).toBeTruthy();
  });

  it('should close when the folder turns out to be gone, so that its error can be read', async () => {
    await open({ 'POST /api/team-proposal': failWith('not_found', { reason: 'no_folder', repositories: [] }) });
    await suggest();
    await click('proposal.ask');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('setup.problem.no_folder')).toBeTruthy();
  });

  it('should go on without a suggestion when reading the project takes too long', async () => {
    await open({ 'POST /api/team-proposal/scan': failWith('unavailable', { reason: 'too_slow' }) });
    await toTeam();
    expect(screen.getByText('setup.problem.too_slow')).toBeTruthy();
    expect((screen.getByRole('radio', { name: /^proposal\.suggest/ }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'setup.add' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('should show a refused folder where adding it would', async () => {
    await open({ 'POST /api/team-proposal/scan': failWith('rule_broken', { reason: 'no_commit', repositories: [] }) });
    await toTeam();

    expect(screen.getByText('setup.problem.no_commit')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /^proposal\.suggest/ })).toBeNull();
  });

  it('should add the project without the team when it is not wanted', async () => {
    const { daemon } = await open();
    await suggest();
    await click('proposal.ask');
    await click('proposal.use');
    await click('proposal.discard');
    const copy = screen.getByRole('radio', { name: /^setup\.team_of/ });
    expect(document.activeElement).toBe(copy);
    await click('setup.add');
    expect(daemon.changes().find(({ call }) => call === 'POST /api/projects')?.body).toEqual({ rootPath: 'C:/code/shop', copyTeamFrom: 'p1' });
  });

  it('should forget the team when another folder is chosen', async () => {
    await open();
    await suggest();
    await click('proposal.ask');
    await click('proposal.use');
    await click('setup.back');
    fireEvent.change(screen.getByLabelText('setup.folder'), { target: { value: 'C:/code/other' } });
    await toTeam();
    expect(screen.queryByRole('group', { name: 'proposal.chosen' })).toBeNull();
    expect((screen.getByRole('radio', { name: /^setup\.team_of/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('should read the folder again while nothing is suggested yet', async () => {
    let answer = scanned({ scan: scan({ size: 'empty', codeFiles: 0 }), account: null, noAccount: 'No account is signed in' });
    const { daemon } = await open({ 'POST /api/team-proposal/scan': () => answer });
    const scans = () => daemon.changes().filter(({ call }) => call === 'POST /api/team-proposal/scan').length;
    await suggest();
    expect(scans()).toBe(1);
    await click('common.close');

    // The owner has committed something and signed in meanwhile.
    answer = scanned();
    await suggest();
    expect(scans()).toBe(2);
    expect(screen.getByRole('button', { name: 'proposal.ask' })).toBeTruthy();
    expect(screen.getByLabelText('proposal.goal')).toBeTruthy();

    await click('common.close');
    await click('setup.back');
    await toTeam();
    expect(scans()).toBe(3);
  });

  it('should open nothing when another team is chosen while the folder is read again', async () => {
    let isFirst = true;
    let finish: (value: unknown) => void = () => {};
    await open({ 'POST /api/team-proposal/scan': () => (isFirst ? scanned() : new Promise(resolve => (finish = resolve))) });
    await suggest();
    await click('common.close');
    isFirst = false;
    await suggest();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: /^setup\.team_step\.standard/ }));
    await act(async () => finish(scanned()));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((screen.getByRole('radio', { name: /^setup\.team_step\.standard/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('should keep the suggestion while the folder stays the same', async () => {
    const { daemon } = await open();
    await suggest();
    await click('proposal.ask');
    await click('proposal.use');
    await click('setup.back');
    await toTeam();

    expect(screen.getByRole('group', { name: 'proposal.chosen' })).toBeTruthy();
    expect(daemon.changes().filter(({ call }) => call === 'POST /api/team-proposal/scan')).toHaveLength(1);
  });
});
