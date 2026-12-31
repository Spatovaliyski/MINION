import { renderHook } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { failWith, installDaemon } from '../../../../testing/daemon';
import { account, role } from '../../../../testing/fixtures';
import { useSaveAccounts, type RoleAccount } from '../useSaveAccounts';

const ROLES = 'GET /api/projects/p1/roles';
const SAVE = 'PUT /api/projects/p1/roles/lead';
const bound = { accountId: 'a1', rank: 0, model: null };
const other = account({ id: 'a2', provider: 'claude' });

const save = (wanted: RoleAccount[], accounts = [account(), other]) => renderHook(() => useSaveAccounts(), { wrapper: ToastProvider }).result.current('p1', wanted, accounts);
const pick = (accountId: string, isChosen = false): RoleAccount => ({ name: 'lead', choice: { accountId, model: null }, isChosen });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useSaveAccounts', () => {
  it('should leave a role that has an account as it is, unless the owner chose', async () => {
    const daemon = installDaemon({ [ROLES]: { roles: [role({ bindings: [bound] })] }, [SAVE]: {} });

    await expect(save([pick('a2')])).resolves.toBe(true);
    expect(daemon.changes()).toEqual([]);

    await expect(save([pick('a2', true)])).resolves.toBe(true);
    expect(daemon.changes()[0]?.body).toMatchObject({ bindings: [{ accountId: 'a2', rank: 0 }, { accountId: 'a1', rank: 1 }] });
  });

  it('should drop the account that the chosen one can not stand beside', async () => {
    const second = account({ id: 'a3' });
    const daemon = installDaemon({ [ROLES]: { roles: [role({ bindings: [bound] })] }, [SAVE]: {} });

    await save([pick('a3', true)], [account(), second]);

    expect(daemon.changes()[0]?.body).toMatchObject({ bindings: [{ accountId: 'a3', rank: 0 }] });
    expect((daemon.changes()[0]?.body as { bindings: unknown[] }).bindings).toHaveLength(1);
  });

  it('should say no while a role is left without an account', async () => {
    installDaemon({ [ROLES]: { roles: [role()] } });

    await expect(save([])).resolves.toBe(false);
  });

  it('should say no when saving is refused', async () => {
    installDaemon({ [ROLES]: { roles: [role()] }, [SAVE]: failWith('internal') });

    await expect(save([pick('a1')])).resolves.toBe(false);
  });
});
