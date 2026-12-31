import { act, renderHook } from '@testing-library/react';
import { useRailCollapsed } from '../useRailCollapsed';
import { useStoredFlag } from '../useStoredFlag';

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('useStoredFlag', () => {
  it('should start with the fallback and remember what was chosen', () => {
    const { result } = renderHook(() => useStoredFlag('minion.test', true));
    expect(result.current[0]).toBe(true);

    act(() => result.current[1](false));

    expect(result.current[0]).toBe(false);
    expect(window.localStorage.getItem('minion.test')).toBe('false');
  });

  it('should keep the choice when the browser rejects the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('private');
    });
    const { result } = renderHook(() => useStoredFlag('minion.test', false));

    act(() => result.current[1](true));

    expect(result.current[0]).toBe(true);
  });
});

describe('useRailCollapsed', () => {
  it('should start open beside a chat and closed elsewhere, each remembered by itself', () => {
    const { result, rerender } = renderHook(({ isChat }) => useRailCollapsed(isChat), { initialProps: { isChat: true } });
    expect(result.current.collapsed).toBe(false);
    act(() => result.current.toggle());

    rerender({ isChat: false });
    expect(result.current.collapsed).toBe(true);
    act(() => result.current.toggle());
    expect(result.current.collapsed).toBe(false);

    rerender({ isChat: true });
    expect(result.current.collapsed).toBe(true);
  });
});
