import { renderHook } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { failWith, installDaemon } from '../../../../testing/daemon';
import { account, role } from '../../../../testing/fixtures';
import { useStaffTeam } from '../useStaffTeam';

const ROLES = 'GET /api/projects/p1/roles';
const lead = role();
const developer = role({ name: 'developer', title: 'Developer', access: 'write' });
const answers = { 'PUT /api/projects/p1/roles/lead': {}, 'PUT /api/projects/p1/roles/developer': {} };
const claude = account({ id: 'a2', alias: 'Claude', provider: 'claude' });

const staff = (accounts = [account()]) => renderHook(() => useStaffTeam(), { wrapper: ToastProvider }).result.current('p1', accounts);
const saved = (daemon: ReturnType<typeof installDaemon>) => daemon.changes().map(({ call, body }) => [call.split('/').at(-1), (body as { bindings: { accountId: string }[] }).bindings.map(({ accountId }) => accountId)]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useStaffTeam', () => {
  it('should give every role the only account', async () => {
    const daemon = installDaemon({ [ROLES]: { roles: [lead, developer] }, ...answers });
    await expect(staff()).resolves.toBe(true);
    expect(saved(daemon)).toEqual([['lead', ['a1']], ['developer', ['a1']]]);
  });

  it('should let the two providers share the work where both are there', async () => {
    const daemon = installDaemon({ [ROLES]: { roles: [lead, developer] }, ...answers });
    await staff([account(), claude]);
    expect(saved(daemon)).toEqual([['lead', ['a2']], ['developer', ['a1']]]);
  });

  it('should not wait for an account that is not signed in, when another one is', async () => {
    const daemon = installDaemon({ [ROLES]: { roles: [lead, developer] }, ...answers });
    await staff([account({ status: 'signed_out' }), claude]);
    expect(saved(daemon)).toEqual([['lead', ['a2']], ['developer', ['a2']]]);
  });

  it('should leave a role as it is that has an account', async () => {
    const daemon = installDaemon({ [ROLES]: { roles: [role({ bindings: [{ accountId: 'a1', rank: 0, model: 'small' }] }), developer] }, ...answers });
    await staff();
    expect(saved(daemon)).toEqual([['developer', ['a1']]]);
  });

  it('should say no while there is no account, or when saving is refused', async () => {
    const daemon = installDaemon({ [ROLES]: { roles: [lead] }, 'PUT /api/projects/p1/roles/lead': failWith('internal') });
    await expect(staff([])).resolves.toBe(false);
    expect(daemon.changes()).toEqual([]);
    await expect(staff()).resolves.toBe(false);
  });
});
