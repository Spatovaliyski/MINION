import { act, renderHook } from '@testing-library/react';
import { account } from '../../testing/fixtures';
import { useAddedAccount } from '../useAddedAccount';

describe('useAddedAccount', () => {
  it('should keep the answer until the account is listed, and forget it for another one', () => {
    const { result } = renderHook(() => useAddedAccount());
    expect(result.current.account).toBeNull();

    act(() => result.current.setAdded(account()));
    expect(result.current.account?.id).toBe('a1');
    expect(result.current.isGone).toBe(false);

    act(() => result.current.restart());
    expect(result.current.account).toBeNull();
  });
});
