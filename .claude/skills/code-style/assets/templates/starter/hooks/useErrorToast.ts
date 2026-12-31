import { {{toastHook}} } from '{{toastModule}}';
import { useTranslation } from '{{i18n}}';

// Codes whose cause the user should hear about in specific terms (service
// down, forbidden, …). Every other code, and a missing one, gets the generic
// per-code message.
const SPECIFIC_ERRORS: Array<number | undefined> = {{specificErrorCodes}};

/**
 * The one way a hook tells the user a call failed: a translated message
 * chosen by error code. Never shows the backend's own text — it can leak
 * internals.
 */
export const useErrorToast = () => {
  const { t } = useTranslation();
  const { addToast } = {{toastHook}}();

  const toastError = (error: { code?: number }) => {
    const code = error?.code;
    addToast({
      kind: 'error',
      message: SPECIFIC_ERRORS.includes(code)
        ? t(`{{specificErrorKey}}.${code}`)
        : t(`{{genericErrorKey}}.${code}`),
    });
  };

  return { toastError };
};
