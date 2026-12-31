import { renderHook } from '{{hookRenderer}}';
import { useErrorToast } from '../useErrorToast';

const addToast = jest.fn();
jest.mock('{{toastModule}}', () => ({
  ...(jest.requireActual('{{toastModule}}') as object),
  {{toastHook}}: () => ({ addToast }),
}));

const toastFor = (error: { code?: number }) => {
  const { result } = renderHook(() => useErrorToast());
  result.current.toastError(error);
  return addToast.mock.calls[0][0];
};

describe('useErrorToast', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should use the specific key for a specific code', () => {
    const code = {{specificErrorCodes}}[0];

    expect(toastFor({ code })).toEqual({
      kind: 'error',
      message: `{{specificErrorKey}}.${code}`,
    });
  });

  it('should use the generic key for any other code', () => {
    expect(toastFor({ code: 999 })).toEqual({
      kind: 'error',
      message: '{{genericErrorKey}}.999',
    });
  });

  it('should use the generic key when there is no code', () => {
    expect(toastFor(new Error('network'))).toEqual({
      kind: 'error',
      message: '{{genericErrorKey}}.undefined',
    });
  });
});
