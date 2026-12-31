import { renderHook, waitFor } from '{{hookRenderer}}';
import { use__Entities__ } from '../use__Entities__';

// The message choice is covered by useErrorToast's own test; here we only
// check that a failure reaches it.
const toastError = jest.fn();
jest.mock('hooks/useErrorToast', () => ({
  useErrorToast: () => ({ toastError }),
}));

const list = jest.fn();
jest.mock('{{servicesDir}}/__Entities__', () => ({
  __Entities__Service: function () {
    return { list };
  },
}));

const __entity__ = (overrides: Partial<{ id: string; name: string }> = {}) => ({
  id: 'id-1',
  name: 'first',
  ...overrides,
});

describe('use__Entities__', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should expose the __entities__ keyed by id', async () => {
    list.mockResolvedValue([__entity__(), __entity__({ id: 'id-2' })]);

    const { result } = renderHook(() => use__Entities__('scope'));

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(false);
    expect(Object.keys(result.current.__entities__)).toEqual(['id-1', 'id-2']);
  });

  it('should flag the error, empty the data and toast when the read fails', async () => {
    list.mockRejectedValue({ code: 7 });

    const { result } = renderHook(() => use__Entities__('scope'));

    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.loading).toBe(false);
    expect(result.current.__entities__).toEqual({});
    expect(toastError).toHaveBeenCalledWith({ code: 7 });
  });

  it('should resolve null from refetch when it fails', async () => {
    list.mockResolvedValueOnce([__entity__()]).mockRejectedValueOnce({ code: 999 });
    const { result } = renderHook(() => use__Entities__('scope'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const fresh = await result.current.refetch();

    expect(fresh).toBeNull();
    expect(toastError).toHaveBeenCalledWith({ code: 999 });
  });
});
