import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { installDialog } from '../../../../../testing/dialog';
import { account, event, overview } from '../../../../../testing/fixtures';

beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

const claude = account({ id: 'a2', alias: 'Claude Home', provider: 'claude', identity: 'me@example.com', sandbox: 'not_applicable' });

const open = (accounts = [claude], answers = {}) => openApp('/settings/accounts', { 'GET /api/overview': overview({ accounts }), ...answers });
const click = async (name: string, inside: HTMLElement = screen.getByRole('main')) => {
  fireEvent.click(within(inside).getByRole('button', { name }));
  await settle();
};
const card = (alias = 'Claude Home') => screen.getByRole('listitem', { name: alias });
const menu = () => click('accounts.row.more', card());
const choose = async (name: string) => {
  fireEvent.click(screen.getByRole('menuitem', { name }));
  await settle();
};

describe('Accounts', () => {
  it('should show who is signed in, why nothing starts and what blocks a write', async () => {
    const codex = account({
      sandbox: 'needs_setup',
      sandboxNote: 'The test command could not write.',
      blocked: [{ model: 'gpt-x', reason: 'Unknown model.' }],
      running: 2,
    });
    await open([claude, codex]);

    expect(within(card()).getByText('me@example.com')).toBeTruthy();
    expect(screen.getByText('The test command could not write.')).toBeTruthy();
    expect(screen.getByText('accounts.blocked.model Unknown model.')).toBeTruthy();
    expect(within(card('Codex Work')).getByText('accounts.turns')).toBeTruthy();
  });

  it('should pause, and change how many workers run at once', async () => {
    const { daemon } = await open([claude], { 'PATCH /api/accounts/a2': claude });

    await click('accounts.pause');
    fireEvent.change(screen.getByLabelText('accounts.workers.label'), { target: { value: '3' } });
    await settle();

    expect(daemon.changes().map(({ body }) => body)).toEqual([{ enabled: false }, { maxParallel: 3 }]);
  });

  it('should say what removing deletes before it does it', async () => {
    const { daemon } = await open([claude], { 'DELETE /api/accounts/a2': { ok: true } });

    await menu();
    await choose('accounts.remove.action');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('accounts.remove.deleted')).toBeTruthy();
    expect(within(dialog).getByText('accounts.remove.kept')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    await click('accounts.remove.action', dialog);

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/accounts/a2' }]);
  });

  it('should set up the Codex sandbox in the chosen way', async () => {
    const codex = account({ sandbox: 'needs_setup' });
    const { daemon } = await open([codex], { 'POST /api/accounts/a1/sandbox': codex });

    await click('accounts.sandbox.set_up');
    fireEvent.click(screen.getByRole('radio', { name: /unelevated/ }));
    await click('accounts.sandbox.set_up', screen.getByRole('dialog'));

    expect(daemon.changes()).toMatchObject([{ body: { mode: 'unelevated' } }]);
  });

  it('should check every account again at once', async () => {
    const { daemon } = await open([claude, account()], { 'POST /api/accounts/a1/refresh': account(), 'POST /api/accounts/a2/refresh': claude });

    await click('accounts.check');

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/accounts/a2/refresh', 'POST /api/accounts/a1/refresh']);
  });

  it('should offer to sign in where an account is signed out', async () => {
    await open([account({ id: 'a2', alias: 'Claude Home', status: 'expired' })]);

    expect(within(card()).getByText('accounts.short.expired')).toBeTruthy();
    expect(within(card()).getByText('rail.status.expired')).toBeTruthy();
    expect(within(card()).getByRole('button', { name: 'accounts.sign_in.start' })).toBeTruthy();
  });

  it('should warn when a provider has two subscriptions', async () => {
    await open([claude, account({ id: 'a3', alias: 'Second', provider: 'claude' })]);

    expect(screen.getByText('accounts.doubled')).toBeTruthy();
  });

  it('should keep what only works on the PC off elsewhere, and say so', async () => {
    await open([claude], { 'GET /api/auth/me': { local: false } });

    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'accounts.add.title' }).disabled).toBe(true);
    await menu();
    for (const name of ['accounts.remove.action', 'accounts.sign_in.again_ready']) {
      expect(screen.getByRole<HTMLButtonElement>('menuitem', { name }).disabled).toBe(true);
    }
    expect(screen.getByText('accounts.pc_only_note')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'accounts.pause' }).disabled).toBe(false);
  });
});

describe('adding an account', () => {
  const fresh = account({ id: 'n1', alias: 'Mine', provider: 'claude', status: 'signed_out', identity: null, sandbox: 'not_applicable' });
  const start = async (answers = {}, accounts = [claude]) => {
    const view = await open(accounts, { 'POST /api/accounts': fresh, ...answers });
    await click('accounts.add.title');
    return view;
  };
  const dialog = () => screen.getByRole('dialog');
  const create = async () => {
    fireEvent.change(screen.getByLabelText('accounts.add.name'), { target: { value: 'Mine' } });
    await click('accounts.add.next', dialog());
  };

  it('should warn first when the provider already has a subscription', async () => {
    await start();

    const alert = within(dialog()).getByRole('alert');
    expect(alert.textContent).toBe('accounts.second');
    // Before anything else in the form.
    expect(alert.parentElement!.firstElementChild).toBe(alert);

    fireEvent.click(screen.getByRole('radio', { name: 'accounts.kind.api_key' }));
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });

  it('should sign in through the browser and report the result', async () => {
    const { daemon } = await start({
      'POST /api/accounts/n1/sign-in': { url: 'https://example.com/sign-in' },
    });
    await create();
    await click('accounts.sign_in.browser', dialog());

    expect(screen.getByRole('link', { name: 'accounts.sign_in.page' }).getAttribute('href')).toBe('https://example.com/sign-in');
    daemon.sendEvents(
      event(11, 'account.sign_in', { accountId: 'n1', phase: 'started' }),
      event(12, 'account.sign_in', { accountId: 'n1', phase: 'duplicate', duplicateOf: 'a2' }),
    );
    await settle();

    expect(within(dialog()).getByText('accounts.sign_in.duplicate')).toBeTruthy();
    expect(within(dialog()).getByRole('button', { name: 'accounts.add.discard' })).toBeTruthy();
    expect(daemon.changes().map(({ body }) => body)).toEqual([{ provider: 'claude', auth: 'subscription', alias: 'Mine' }, { method: 'browser' }]);
  });

  it('should start over when the daemon removed the entry of a login that was there already', async () => {
    const { daemon } = await start({ 'POST /api/accounts/n1/sign-in': { url: null } });
    await create();
    daemon.sendEvents(event(11, 'account.updated', { account: fresh }));
    await settle();
    await click('accounts.sign_in.browser', dialog());
    daemon.sendEvents(
      event(12, 'account.sign_in', { accountId: 'n1', phase: 'started' }),
      event(13, 'account.sign_in', { accountId: 'n1', phase: 'duplicate', duplicateOf: 'a2' }),
      event(14, 'account.removed', { accountId: 'n1' }),
    );
    await settle();

    expect(within(dialog()).getByText('accounts.sign_in.duplicate')).toBeTruthy();
    for (const name of ['accounts.add.discard', 'accounts.sign_in.again']) expect(within(dialog()).queryByRole('button', { name })).toBeNull();
    await click('accounts.add.restart', dialog());
    expect(screen.getByLabelText('accounts.add.name')).toBeTruthy();
  });

  it('should not take the end of a given up attempt for the end of the next one', async () => {
    const { daemon } = await start({ 'POST /api/accounts/n1/sign-in': { url: null }, 'DELETE /api/accounts/n1/sign-in': { ok: true } });
    await create();
    await click('accounts.sign_in.browser', dialog());
    daemon.sendEvents(event(11, 'account.sign_in', { accountId: 'n1', phase: 'started' }));
    await settle();

    await click('accounts.sign_in.terminal', dialog());
    daemon.sendEvents(event(12, 'account.sign_in', { accountId: 'n1', phase: 'cancelled' }));
    await settle();

    expect(within(dialog()).getByText('accounts.sign_in.waiting_terminal')).toBeTruthy();
  });

  it('should cancel a waiting sign-in when its dialog is closed', async () => {
    const { daemon } = await start({
      'POST /api/accounts/n1/sign-in': { url: null },
      'DELETE /api/accounts/n1/sign-in': { ok: true },
    });
    await create();
    await click('accounts.sign_in.browser', dialog());
    await click('common.close', dialog());

    expect(daemon.changes().at(-1)).toMatchObject({ call: 'DELETE /api/accounts/n1/sign-in' });
  });

  it('should send an API key once and empty the field', async () => {
    const keyed = { ...fresh, auth: 'api_key' as const };
    const { daemon } = await start({ 'POST /api/accounts': keyed, 'PUT /api/accounts/n1/api-key': () => new Response('{}', { status: 500 }) });
    fireEvent.click(screen.getByRole('radio', { name: 'accounts.kind.api_key' }));
    await create();

    const field = screen.getByLabelText<HTMLInputElement>('accounts.key.label');
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: 'sk-test-0000000' } });
    await click('accounts.key.save', dialog());

    expect(field.value).toBe('');
    expect(daemon.changes().at(-1)).toMatchObject({ call: 'PUT /api/accounts/n1/api-key', body: { apiKey: 'sk-test-0000000' } });
    expect(document.body.textContent).not.toContain('sk-test');
  });
});
