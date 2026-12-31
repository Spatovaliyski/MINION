import { fireEvent, screen, waitFor } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { account, overview, setup } from '../../../../../testing/fixtures';

const added = account({ id: 'a9', alias: 'Work', provider: 'claude', status: 'signed_out' });

/** The account step of the first start, which is the second one. */
const open = async (answers: Answers = {}, local = true) => {
  const program = (name: 'git' | 'claude' | 'codex') => ({ name, path: null, version: '2.0.0', source: 'system' as const, minVersion: null, status: 'ok' as const, installUrl: '', offer: null });
  const app = await openApp('/', {
    'GET /api/auth/me': { device: {}, local },
    'GET /api/overview': overview({ projects: [], sessions: [], accounts: [] }),
    'GET /api/setup': setup({ programs: [program('git'), program('claude'), program('codex')] }),
    'POST /api/accounts': added,
    'GET /api/accounts/a9/sign-in': { state: null },
    'POST /api/accounts/a9/sign-in': { phase: 'waiting', url: 'https://example.com/sign-in', userCode: null, message: null, duplicateOf: null, needsCode: false },
    'DELETE /api/accounts/a9/sign-in': {},
    ...answers,
  });
  await click('setup.next');
  return app;
};
async function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
}
const name = (value: string) => fireEvent.change(screen.getByLabelText('accounts.add.name'), { target: { value } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AccountStep', () => {
  it('should add an account and begin its sign-in inside the page', async () => {
    const { daemon } = await open();
    fireEvent.click(screen.getByRole('radio', { name: /rail\.provider\.codex/ }));
    name(' Work ');
    await click('accounts.sign_in.browser');

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/accounts', 'POST /api/accounts/a9/sign-in']);
    expect(daemon.changes()[0]?.body).toEqual({ provider: 'codex', auth: 'subscription', alias: 'Work' });
    expect(screen.queryByRole('dialog')).toBeNull();

    await click('setup.sign_in_later');
    expect(screen.getByRole('heading', { level: 1, name: 'setup.steps.project.title' })).toBeTruthy();
    expect(daemon.changes().at(-1)?.call).toBe('DELETE /api/accounts/a9/sign-in');
  });

  it('should ask for the key of an account that uses one, and save it with the main button', async () => {
    const { daemon } = await open({ 'POST /api/accounts': account({ id: 'a9', auth: 'api_key', status: 'signed_out' }), 'PUT /api/accounts/a9/api-key': account({ id: 'a9', auth: 'api_key' }) });
    fireEvent.click(screen.getByRole('radio', { name: 'accounts.kind.api_key' }));
    name('Work');
    await click('accounts.add.next');

    expect(screen.getAllByRole('button', { name: 'accounts.key.save' })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('accounts.key.label'), { target: { value: 'sk-test-0123456789' } });
    await click('accounts.key.save');
    expect(daemon.changes().at(-1)?.body).toEqual({ apiKey: 'sk-test-0123456789' });
  });

  it('should install the program that is missing, and then add the account', async () => {
    const program = (name: 'git' | 'claude' | 'codex', status: 'ok' | 'missing') => ({ name, path: null, version: null, source: null, minVersion: null, status, installUrl: '', offer: status === 'ok' ? null : { version: '2.0.0', downloadBytes: 1000 } });
    const view = { id: 'i1', name: 'claude', version: '2.0.0', state: 'installing', phase: 'downloading', receivedBytes: 10, totalBytes: 1000, problem: null };
    const { daemon } = await open({
      'GET /api/setup': setup({ programs: [program('git', 'ok'), program('claude', 'missing'), program('codex', 'missing')] }),
      'GET /api/install': { install: null },
      'POST /api/install': view,
    });
    name('Work');
    await click('setup.install_sign_in');
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(daemon.changes()).toEqual([{ call: 'POST /api/install', body: { name: 'claude' } }]);

    daemon.answers['GET /api/install'] = { install: { ...view, state: 'done' } };
    await waitFor(() => expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/install', 'POST /api/accounts', 'POST /api/accounts/a9/sign-in']), { timeout: 5000 });
  });

  it('should not add an account for another install that was in the way', async () => {
    const lacking = (name: 'claude' | 'codex') => ({ name, path: null, version: null, source: null, minVersion: null, status: 'missing' as const, installUrl: '', offer: { version: '2.0.0', downloadBytes: 1000 } });
    const other = { id: 'i1', name: 'codex', version: '2.0.0', state: 'installing', phase: 'downloading', receivedBytes: 10, totalBytes: 1000, problem: null };
    const { daemon } = await open({
      'GET /api/setup': setup({ programs: [lacking('claude'), lacking('codex')] }),
      'GET /api/install': { install: null },
      'POST /api/install': failWith('busy'),
    });
    name('Work');
    daemon.answers['GET /api/install'] = { install: other };
    await click('setup.install_sign_in');
    await waitFor(() => expect(screen.getByRole('progressbar')).toBeTruthy());

    daemon.answers['GET /api/install'] = { install: { ...other, state: 'done' } };
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull(), { timeout: 5000 });
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/install']);
  });

  it('should lead to the agents when MINION can not install the program', async () => {
    const broken = (name: 'claude' | 'codex') => ({ name, path: null, version: null, source: null, minVersion: null, status: 'broken' as const, installUrl: '', offer: null });
    await open({ 'GET /api/setup': setup({ programs: [broken('claude'), broken('codex')] }) });

    expect(screen.getByRole('link', { name: 'setup.open_agents' }).getAttribute('href')).toBe('/settings/agents');
  });

  it('should count an account that exists as done', async () => {
    await open({ 'GET /api/overview': overview({ projects: [], sessions: [], accounts: [account()] }) });

    expect(screen.queryByLabelText('accounts.add.name')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'setup.steps.account.title_done' })).toBeTruthy();
    expect(screen.getByText('Codex Work')).toBeTruthy();
    await click('setup.next');
    expect(screen.getByRole('heading', { level: 1, name: 'setup.steps.project.title' })).toBeTruthy();
  });

  it('should begin the sign-in of an account that waits for it with the button at the foot', async () => {
    const { daemon } = await open({ 'GET /api/overview': overview({ projects: [], sessions: [], accounts: [added] }) });
    await click('accounts.sign_in.start');

    const start = screen.getAllByRole('button', { name: 'accounts.sign_in.browser' });
    expect(start).toHaveLength(1);
    expect(start[0]!.parentElement).toBe(screen.getByRole('button', { name: 'setup.sign_in_later' }).parentElement);
    await click('accounts.sign_in.browser');
    expect(daemon.changes().at(-1)?.call).toBe('POST /api/accounts/a9/sign-in');
  });

  it('should stay when adding the account fails', async () => {
    await open({ 'POST /api/accounts': failWith('internal') });
    name('Work');
    await click('accounts.sign_in.browser');

    expect(screen.getByLabelText('accounts.add.name')).toBeTruthy();
  });

  it('should leave adding an account to the PC', async () => {
    await open({}, false);
    name('Work');

    expect((screen.getByRole('button', { name: 'accounts.sign_in.browser' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('accounts.local_only')).toBeTruthy();
  });
});
