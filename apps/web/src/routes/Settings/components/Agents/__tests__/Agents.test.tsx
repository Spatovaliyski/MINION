import type { SetupView } from '@orc/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import type { Answers } from '../../../../../testing/daemon';
import { account, model, overview, setup } from '../../../../../testing/fixtures';

type Program = SetupView['programs'][number];
const program = (name: Program['name'], o: Partial<Program> = {}): Program => ({ name, path: 'x', version: '2.0.0', source: 'system', minVersion: null, status: 'ok', installUrl: `https://example.com/${name}`, offer: null, ...o });
const missing = { status: 'missing', path: null, version: null, source: null, offer: { version: '2.1.0', downloadBytes: 1000 } } as const;
const view = { id: 'i1', name: 'codex', version: '2.1.0', state: 'installing', phase: 'downloading', receivedBytes: 10, totalBytes: 1000, problem: null };

const open = (programs: Program[], answers: Answers = {}, local = true) =>
  openApp('/settings/agents', {
    'GET /api/auth/me': { device: {}, local },
    'GET /api/overview': overview({ accounts: [account({ models: [model('m1', 'Large')] })] }),
    'GET /api/setup': setup({ programs: [program('git'), ...programs] }),
    'GET /api/install': { install: null },
    ...answers,
  });
const agent = (name: string) => within(screen.getByRole('region', { name: `setup.program.${name}` }));
const click = async (within: ReturnType<typeof agent>, name: string) => {
  fireEvent.click(within.getByRole('button', { name }));
  await settle();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Agents', () => {
  it('should show each agent with its program, accounts and models', async () => {
    await open([program('claude'), program('codex', { source: 'own' })]);

    expect(agent('claude').getByText('agents.source.system')).toBeTruthy();
    expect(agent('claude').getByText('agents.no_accounts')).toBeTruthy();
    // What the owner installed is not for MINION to remove.
    expect(agent('claude').queryByRole('button')).toBeNull();
    expect(agent('codex').getByText('agents.source.own')).toBeTruthy();
    expect(agent('codex').getByText('Codex Work')).toBeTruthy();
    expect(agent('codex').getByText('Large')).toBeTruthy();
    expect(agent('codex').getByRole('link', { name: 'agents.open_accounts' }).getAttribute('href')).toBe('/settings/accounts');
  });

  it('should install a missing one and look again when it is done', async () => {
    const { daemon } = await open([program('claude'), program('codex', missing)], { 'POST /api/install': view });
    await click(agent('codex'), 'agents.install');
    expect(agent('codex').getByRole('progressbar')).toBeTruthy();
    expect(agent('claude').queryByRole('progressbar')).toBeNull();

    daemon.answers['GET /api/setup'] = setup({ programs: [program('git'), program('claude'), program('codex', { source: 'own' })] });
    daemon.answers['GET /api/install'] = { install: { ...view, state: 'done' } };
    await waitFor(() => expect(agent('codex').getByText('agents.source.own')).toBeTruthy(), { timeout: 5000 });
    expect(daemon.changes()).toEqual([{ call: 'POST /api/install', body: { name: 'codex' } }]);
  });

  it('should offer the newer version of its own copy, and remove it after a question', async () => {
    const { daemon } = await open([program('claude', { source: 'own', offer: missing.offer })], { 'DELETE /api/programs/claude': { ok: true } });
    expect(agent('claude').getByRole('button', { name: 'agents.update' })).toBeTruthy();

    await click(agent('claude'), 'agents.remove.action');
    expect(daemon.changes()).toEqual([]);
    await click(within(screen.getByRole('dialog')), 'agents.remove.action');
    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/programs/claude']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should leave installing to the PC', async () => {
    await open([program('codex', missing)], {}, false);

    expect((agent('codex').getByRole('button', { name: 'agents.install' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('agents.local_only')).toBeTruthy();
  });
});
