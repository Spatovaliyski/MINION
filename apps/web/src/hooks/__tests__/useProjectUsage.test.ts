import type { ProjectUsage, SessionView } from '@orc/contracts';
import { act, renderHook, waitFor } from '@testing-library/react';
import { settle } from '../../testing/app';
import { failWith, installDaemon } from '../../testing/daemon';
import { groupUsage, session } from '../../testing/fixtures';
import { LiveProvider } from '../useLive';
import { useProjectUsage } from '../useProjectUsage';

const USAGE = 'GET /api/projects/p1/usage';
const usage = (turns: number): ProjectUsage => ({ groups: [groupUsage({ turns })], goals: [] });
const running = [session({ runningTurn: { id: 'turn1', startedAt: 1 } })];

const show = (projectId: string | null, sessions: SessionView[]) =>
  renderHook(({ list }: { list: SessionView[] }) => useProjectUsage(projectId, list), { initialProps: { list: sessions } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useProjectUsage', () => {
  it('should read the numbers again when a turn has ended, and keep them when that fails', async () => {
    const daemon = installDaemon({ [USAGE]: usage(1) });
    const { result, rerender } = show('p1', running);
    await waitFor(() => expect(result.current).toEqual(usage(1)));

    // Other news of a session changes no number.
    rerender({ list: [{ ...running[0]!, title: 'Renamed' }] });
    daemon.answers[USAGE] = usage(2);
    rerender({ list: [session()] });
    await waitFor(() => expect(result.current).toEqual(usage(2)));
    expect(daemon.calls.filter(({ call }) => call === USAGE)).toHaveLength(2);

    daemon.answers[USAGE] = failWith('internal');
    rerender({ list: running });
    await waitFor(() => expect(daemon.calls.filter(({ call }) => call === USAGE)).toHaveLength(3));
    expect(result.current).toEqual(usage(2));
  });

  it('should read them again once the connection is back, as turns can end unseen', async () => {
    const daemon = installDaemon({ [USAGE]: failWith('internal') });
    const { result } = renderHook(() => useProjectUsage('p1', []), { wrapper: LiveProvider });
    const connect = async () => {
      await settle();
      act(() => daemon.goOnline());
      await settle();
    };
    await connect();
    expect(result.current).toBeNull();

    daemon.answers[USAGE] = usage(1);
    act(() => void window.dispatchEvent(new Event('online')));
    await connect();
    expect(result.current).toEqual(usage(1));
  });

  it('should ask for nothing without a project', () => {
    const daemon = installDaemon();
    expect(show(null, []).result.current).toBeNull();
    expect(daemon.calls).toEqual([]);
  });
});
