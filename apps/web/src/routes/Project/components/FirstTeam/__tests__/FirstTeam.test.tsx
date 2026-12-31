import type { AccountView, Role } from '@orc/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import type { Answers } from '../../../../../testing/daemon';
import { account, overview, role, snapshot, task } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';

const claude = account({ id: 'a2', alias: 'Claude', provider: 'claude' });
const on = (id: string) => [{ accountId: id, rank: 0, model: null }];
const developer = (o: Partial<Role> = {}) => role({ name: 'developer', title: 'Developer', access: 'write', ...o });

const open = (accounts: AccountView[], roles: Role[], answers: Answers = {}) =>
  openApp('/projects/p1', {
    'GET /api/overview': overview({ accounts, sessions: [] }),
    'GET /api/projects/p1/snapshot': snapshot({ roles, sessions: [], leadSessionId: null }),
    ...answers,
  });
const canSend = () => {
  fireEvent.change(screen.getByRole('textbox', { name: 'composer.label' }), { target: { value: 'Sell tea' } });
  return !(screen.getByRole('button', { name: 'composer.send' }) as HTMLButtonElement).disabled;
};

beforeEach(installLayout);
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FirstTeam', () => {
  it('should lead to the agents and back while there is none, and let nothing be sent', async () => {
    const { router } = await open([], [role()]);
    expect(screen.getByText('session.first.title')).toBeTruthy();
    expect(screen.getByText('session.first.no_agent')).toBeTruthy();
    expect(canSend()).toBe(false);

    fireEvent.click(screen.getByRole('link', { name: 'session.first.choose' }));
    await settle();
    expect(router.state.location).toMatchObject({ pathname: '/start', state: { origin: '/projects/p1' } });
  });

  it('should ask for a sign-in where no account is ready', async () => {
    await open([account({ status: 'signed_out' })], [role()]);
    expect(screen.getByText('session.first.signed_out')).toBeTruthy();
    expect(canSend()).toBe(false);
  });

  it('should say who works, by the first account of each role', async () => {
    const first = await open([account(), claude], [role({ bindings: on('a1') }), developer({ bindings: on('a1') })]);
    expect(screen.getByText('session.first.alone')).toBeTruthy();
    expect(canSend()).toBe(true);
    first.unmount();

    await open([account(), claude], [role({ bindings: on('a2') }), developer({ bindings: on('a1') })]);
    expect(screen.getByText('session.first.shared')).toBeTruthy();
  });

  it('should give the roles without an account one', async () => {
    const { daemon } = await open([account()], [role()], { 'GET /api/projects/p1/roles': { roles: [role()] }, 'PUT /api/projects/p1/roles/lead': {} });
    fireEvent.click(screen.getByRole('button', { name: 'session.first.staff' }));
    await settle();
    expect(daemon.changes()).toMatchObject([{ call: 'PUT /api/projects/p1/roles/lead', body: { bindings: on('a1') } }]);
  });

  it('should be gone once there was work', async () => {
    await open([account()], [role({ bindings: on('a1') })], { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [], leadSessionId: null, tasks: [task()] }) });
    expect(screen.queryByText('session.first.title')).toBeNull();
    expect(screen.getByText('session.empty_lead')).toBeTruthy();
  });
});
