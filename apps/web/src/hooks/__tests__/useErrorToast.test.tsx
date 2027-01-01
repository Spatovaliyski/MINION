import { OrcError } from '@orc/contracts';
import { renderHook } from '@testing-library/react';
import { useErrorToast } from 'hooks/useErrorToast';

const addToast = vi.fn();
vi.mock('hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

const toastFor = (error: unknown) => {
  const { result } = renderHook(() => useErrorToast());
  result.current.toastError(error);
  return addToast.mock.calls[0]![0];
};

describe('useErrorToast', () => {
  beforeEach(() => addToast.mockReset());

  it.each([
    [new OrcError('offline', 'x'), 'errors.specific.offline'],
    [new OrcError('forbidden', 'x'), 'errors.specific.forbidden'],
    [new OrcError('stale', 'x'), 'errors.code.stale'],
    [new OrcError('rule_broken', 'x', { reason: 'git' }), 'errors.old_git'],
    [new OrcError('rule_broken', 'x', { reason: 'lfs' }), 'errors.code.rule_broken'],
    [new Error('secret backend text'), 'errors.code.unknown'],
    [{ code: 'ENOENT' }, 'errors.code.unknown'],
    [undefined, 'errors.code.unknown'],
  ])('should translate %o by its code', (error, message) => {
    expect(toastFor(error)).toEqual({ kind: 'error', message });
  });
});
