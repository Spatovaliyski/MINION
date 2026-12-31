import { act, renderHook } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { installDaemon } from '../../../../testing/daemon';
import { useProjectForm } from '../useProjectForm';

const show = (onStale = vi.fn()) => {
  installDaemon({ 'GET /api/clone': { clone: null } });
  return { onStale, ...renderHook(() => useProjectForm(onStale), { wrapper: ToastProvider }) };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useProjectForm', () => {
  it('should take the quotes off a path and forget what was found about another folder', () => {
    const { result, onStale } = show();

    act(() => result.current.changeFolder(' "C:\\code\\shop" '));
    expect(result.current.path).toBe('C:\\code\\shop');
    act(() => result.current.changeBranch('next'));
    expect(onStale).toHaveBeenCalledTimes(2);
  });

  it('should name the folder of a clone after its address until the owner does', () => {
    const { result } = show();

    act(() => result.current.changeClone({ address: 'https://example.com/me/tea.git' }));
    expect(result.current.toClone.name).toBe('tea');
    act(() => result.current.changeClone({ name: 'shop' }));
    expect(result.current.toClone.name).toBe('shop');
  });
});
