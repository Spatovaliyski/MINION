import type { CloneView } from '@orc/contracts';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { failWith, installDaemon } from '../../../../testing/daemon';
import { useClone } from '../useClone';

const GET = 'GET /api/clone';
const view = (o: Partial<CloneView> = {}): CloneView => ({ id: 'c1', folder: 'C:/code/shop', address: 'https://example.com/shop.git', parent: 'C:/code', name: 'shop', state: 'cloning', phase: 'receiving', percent: 40, problem: null, ...o });
const wanted = { address: 'https://example.com/shop.git', parent: 'C:/code', name: 'shop' };

const show = (onDone = vi.fn()) => ({ onDone, ...renderHook(() => useClone(true, onDone), { wrapper: ToastProvider }) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useClone', () => {
  it('should ask how it goes until it is done, say so once and forget it', async () => {
    const daemon = installDaemon({ [GET]: { clone: null, parent: 'C:/code' }, 'POST /api/clone': view(), 'DELETE /api/clone/c1': { ok: true } });
    const { result, onDone } = show();

    await act(() => result.current.start(wanted));
    expect(result.current.isCloning).toBe(true);
    daemon.answers[GET] = { clone: view({ state: 'done', percent: null }) };

    await waitFor(() => expect(onDone).toHaveBeenCalledWith('C:/code/shop', true), { timeout: 5000 });
    // The callback comes a moment before the page is drawn again.
    await waitFor(() => expect(result.current.clone).toBeNull());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/clone', 'DELETE /api/clone/c1']);
  });

  it('should find the one that runs when the page comes back, and stop it', async () => {
    installDaemon({ [GET]: { clone: view() }, 'DELETE /api/clone/c1': { ok: true } });
    const { result, onDone } = show();
    await waitFor(() => expect(result.current.isCloning).toBe(true));

    await act(() => result.current.stop());
    expect(result.current.clone).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('should keep why it was refused until the owner changes something', async () => {
    installDaemon({ [GET]: { clone: null, parent: 'C:/code' }, 'POST /api/clone': failWith('invalid', { reason: 'credentials', detail: null }) });
    const { result } = show();

    await act(() => result.current.start(wanted));
    expect(result.current.problem).toEqual({ reason: 'credentials', detail: null });
    act(() => result.current.dismiss());
    expect(result.current.problem).toBeNull();
  });
});
