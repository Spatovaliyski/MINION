import { renderHook, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { failWith, installDaemon } from '../../../../testing/daemon';
import { role } from '../../../../testing/fixtures';
import { useTeamRoles } from '../useTeamRoles';

const show = (projectId: string | null) => renderHook(() => useTeamRoles(projectId), { wrapper: ToastProvider });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useTeamRoles', () => {
  it('should read the roles of the project', async () => {
    installDaemon({ 'GET /api/projects/p1/roles': { roles: [role()] } });
    const { result } = show('p1');

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.roles).toEqual([role()]));
    expect(result.current.loading).toBe(false);
  });

  it('should read nothing without a project', () => {
    const daemon = installDaemon({});

    expect(show(null).result.current).toEqual({ roles: null, loading: false });
    expect(daemon.calls).toEqual([]);
  });

  it('should stop waiting when they can not be read', async () => {
    installDaemon({ 'GET /api/projects/p1/roles': failWith('internal') });
    const { result } = show('p1');

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.roles).toBeNull();
  });
});
