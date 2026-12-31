import { act, renderHook, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { EnvironmentProvider } from 'hooks/useEnvironment';
import * as React from 'react';
import { installDaemon } from '../../../../testing/daemon';
import { useProjectForm } from '../useProjectForm';

const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(ToastProvider, null, React.createElement(EnvironmentProvider, null, children));

const show = () => {
  installDaemon({ 'GET /api/clone': { clone: null, parent: 'C:/code' } });
  const listeners = { onStale: vi.fn(), onCloned: vi.fn() };
  return { ...listeners, ...renderHook(() => useProjectForm(listeners), { wrapper }) };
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

  it('should suggest where a clone goes until the owner says where', async () => {
    const { result } = show();

    await waitFor(() => expect(result.current.toClone.parent).toBe('C:/code'));
    act(() => result.current.changeClone({ parent: '' }));
    expect(result.current.toClone.parent).toBe('');
  });
});
