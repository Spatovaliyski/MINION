import type { InstallView } from '@orc/contracts';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { failWith, installDaemon } from '../../testing/daemon';
import { useInstall } from '../useInstall';

const GET = 'GET /api/install';
const view = (o: Partial<InstallView> = {}): InstallView => ({ id: 'i1', name: 'codex', version: '1.0.0', state: 'installing', phase: 'downloading', receivedBytes: 40, totalBytes: 100, problem: null, ...o });

const show = (enabled = true, onDone = vi.fn()) => ({ onDone, ...renderHook(() => useInstall(enabled, onDone), { wrapper: ToastProvider }) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useInstall', () => {
  it('should ask how it goes until it is done, and say so once', async () => {
    const daemon = installDaemon({ [GET]: { install: null }, 'POST /api/install': view() });
    const { result, onDone } = show();

    await act(() => result.current.start('codex'));
    expect(result.current.isInstalling).toBe(true);
    daemon.answers[GET] = { install: view({ state: 'done' }) };

    await waitFor(() => expect(onDone).toHaveBeenCalledWith('codex'), { timeout: 5000 });
    // The callback comes a moment before the page is drawn again.
    await waitFor(() => expect(result.current.install).toBeNull());
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('should find the one that runs when the page comes back, and stop it', async () => {
    const daemon = installDaemon({ [GET]: { install: view() }, 'DELETE /api/install/i1': { ok: true } });
    const { result, onDone } = show();
    await waitFor(() => expect(result.current.isInstalling).toBe(true));

    await act(() => result.current.stop());
    expect(result.current.install).toBeNull();
    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/install/i1']);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('should keep quiet about one that was done before the page came', async () => {
    const daemon = installDaemon({ [GET]: { install: view({ state: 'done' }) } });
    const { result, onDone } = show();

    await waitFor(() => expect(daemon.changes()).toEqual([]));
    await act(async () => {});
    expect(result.current.install).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('should show the one that is in the way', async () => {
    const daemon = installDaemon({ [GET]: { install: null }, 'POST /api/install': failWith('busy') });
    const { result } = show();
    await act(async () => {});
    daemon.answers[GET] = { install: view({ name: 'claude' }) };

    await act(() => result.current.start('codex'));
    await waitFor(() => expect(result.current.install?.name).toBe('claude'));
  });
});
