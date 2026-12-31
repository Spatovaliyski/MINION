import type { InstallView, SetupView } from '@orc/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { account, event, overview, project, role, setup } from '../../../testing/fixtures';

const INSTALL = 'GET /api/install';
const offer = { version: '1.0.0', downloadBytes: 100 };
const program = (name: 'git' | 'claude' | 'codex', o: Partial<SetupView['programs'][number]> = {}): SetupView['programs'][number] => ({
  name,
  path: null,
  version: null,
  source: null,
  minVersion: null,
  status: 'missing',
  installUrl: `https://example.com/${name}`,
  offer: offer as SetupView['programs'][number]['offer'],
  ...o,
});
const found = (name: 'git' | 'claude' | 'codex') => program(name, { status: 'ok', path: `C:/${name}`, version: '2.0.0', offer: null });
const install = (o: Partial<InstallView> = {}): InstallView => ({ id: 'i1', name: 'codex', version: '1.0.0', state: 'installing', phase: 'downloading', receivedBytes: 71, totalBytes: 100, problem: null, ...o });

const open = (view: Partial<SetupView>, answers: Answers = {}, accounts = [] as ReturnType<typeof account>[]) =>
  openApp('/', { 'GET /api/overview': overview({ projects: [], accounts, sessions: [] }), 'GET /api/setup': setup(view), [INSTALL]: { install: null }, 'GET /api/clone': { clone: null, parent: 'C:/code' }, ...answers });
const click = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const pick = (name: 'claude' | 'codex') => fireEvent.click(screen.getByRole('checkbox', { name: `setup.program.${name}` }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FirstStart', () => {
  it('should come first, need no agent, and lead to the first project', async () => {
    const { daemon, router } = await open({ programs: [found('git'), program('claude'), program('codex')] });
    expect(router.state.location.pathname).toBe('/start');
    expect(screen.getAllByRole('checkbox').some(box => (box as HTMLInputElement).checked)).toBe(false);

    await click('firstStart.skip');
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: 'setup.heading_first' })).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
  });

  it('should not come back for somebody who is signed in', async () => {
    const { router } = await open({}, {}, [account()]);
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: 'setup.heading_first' })).toBeTruthy();
  });

  it('should find agents by their name and by who makes them', async () => {
    await open({ programs: [found('git'), program('claude'), found('codex')] });
    const names = () => within(screen.getByRole('list', { name: 'firstStart.agents' })).queryAllByRole('checkbox').map(box => box.getAttribute('aria-label'));
    const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
    expect(names()).toEqual(['setup.program.claude', 'setup.program.codex']);
    expect(screen.getByText('firstStart.found')).toBeTruthy();

    search('maker.CODEX');
    expect(names()).toEqual(['setup.program.codex']);
    search('gemini');
    expect(screen.getByText('firstStart.no_match')).toBeTruthy();
  });

  it('should install Git first, then what was picked, and then ask for the sign-in', async () => {
    let done = false;
    const { daemon } = await open(
      { ready: false, programs: [program('git'), program('claude'), program('codex')] },
      {
        'POST /api/install': ({ body }: { body: unknown }) => {
          done = false;
          return install({ id: `i-${(body as { name: string }).name}`, name: (body as { name: 'git' }).name });
        },
      },
    );
    const started = () => daemon.changes().filter(({ call }) => call === 'POST /api/install').map(({ body }) => (body as { name: string }).name);
    daemon.answers[INSTALL] = () => {
      const name = started().at(-1) as 'git';
      return { install: install({ id: `i-${name}`, name, ...(done && { state: 'done' }) }) };
    };
    pick('codex');
    await click('firstStart.install');
    expect(started()).toEqual(['git']);
    expect(screen.getByText('firstStart.next')).toBeTruthy();

    done = true;
    await waitFor(() => expect(started()).toEqual(['git', 'codex']), { timeout: 5000 });
    expect(await screen.findByRole('progressbar', { name: 'agents.progress' })).toBeTruthy();
    done = true;
    await waitFor(() => expect(screen.getByRole('heading', { name: 'firstStart.sign_in.title' })).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByText('setup.program.codex')).toBeTruthy();
    expect(screen.queryByText('setup.program.claude')).toBeNull();
  });

  it('should say what went wrong with an install, and try it again', async () => {
    const failed = install({ state: 'failed', problem: 'download' as InstallView['problem'] });
    const { daemon } = await open({ programs: [found('git'), program('claude'), program('codex')] }, { 'POST /api/install': failed, 'DELETE /api/install/i1': { ok: true } });
    pick('codex');
    await click('firstStart.install');
    expect(screen.getByRole('alert')).toBeTruthy();

    await click('firstStart.try_again');
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/install', 'POST /api/install']);
    await click('firstStart.back');
    expect((screen.getByRole('checkbox', { name: 'setup.program.codex' }) as HTMLInputElement).checked).toBe(true);
  });

  it('should show an install that went on while the page was loaded again', async () => {
    await open({ programs: [found('git'), program('claude'), program('codex')] }, { [INSTALL]: { install: install() } });
    expect(screen.getByRole('heading', { name: 'firstStart.installing.title' })).toBeTruthy();
    expect(screen.getByText('firstStart.phase.downloading')).toBeTruthy();
  });

  it('should leave to the owner what MINION has no copy of', async () => {
    await open({ ready: false, programs: [program('git', { offer: null }), program('claude', { offer: null }), program('codex')] });
    expect((screen.getByRole('checkbox', { name: 'setup.program.claude' }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'agents.instructions' }).getAttribute('href')).toBe('https://example.com/claude');
    expect(screen.getByRole('link', { name: 'setup.get' }).getAttribute('href')).toBe('https://example.com/git');
    expect(screen.getByRole('button', { name: 'setup.check_again' })).toBeTruthy();
  });

  it('should add the account at the press of the sign-in, and take it away after a cancel', async () => {
    const waiting = account({ id: 'a9', alias: 'Codex', status: 'signed_out', identity: null });
    const { daemon } = await open(
      { programs: [found('git'), program('claude'), found('codex')] },
      { 'POST /api/accounts': waiting, 'POST /api/accounts/a9/sign-in': failWith('unavailable'), 'DELETE /api/accounts/a9': { ok: true } },
    );
    pick('codex');
    await click('firstStart.continue');
    expect(daemon.changes()).toEqual([]);
    expect((screen.getByRole('button', { name: 'firstStart.start' }) as HTMLButtonElement).disabled).toBe(true);

    await click('accounts.sign_in.start');
    expect(daemon.changes()[0]).toMatchObject({ call: 'POST /api/accounts', body: { provider: 'codex', auth: 'subscription' } });
    expect(daemon.changes()[1]!.call).toContain('/api/accounts/a9/');

    await click('firstStart.cancel');
    expect(daemon.changes().at(-1)!.call).toBe('DELETE /api/accounts/a9');
    expect(screen.getByRole('button', { name: 'firstStart.use_key' })).toBeTruthy();
  });

  it('should lead back to the chat it was opened from, whose team has its account then', async () => {
    const { daemon, router } = await openApp('/projects/p1', {
      'GET /api/overview': overview({ accounts: [], sessions: [] }),
      'GET /api/setup': setup({ programs: [found('git'), program('claude'), found('codex')] }),
      [INSTALL]: { install: null },
      'GET /api/projects/p1/roles': { roles: [role()] },
      'PUT /api/projects/p1/roles/lead': {},
    });
    await act(() => router.navigate('/start', { state: { origin: '/projects/p1' } }));
    await settle();
    pick('codex');
    await click('firstStart.continue');
    act(() => daemon.sendEvents(event(11, 'account.updated', { account: account() } as never)));
    await settle();
    expect(screen.getByText('firstStart.signed_in')).toBeTruthy();

    await click('firstStart.start');
    expect(daemon.changes()).toMatchObject([{ call: 'PUT /api/projects/p1/roles/lead', body: { bindings: [{ accountId: 'a1' }] } }]);
    expect(router.state.location.pathname).toBe(`/projects/${project().id}`);
  });
});
