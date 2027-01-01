import { MIN_LINK_GIT_VERSION, OrcError, type ErrorCode } from '@orc/contracts';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';

// Codes the owner can act on in a specific way, so they get their own wording.
const SPECIFIC_ERRORS: readonly ErrorCode[] = ['unauthorized', 'forbidden', 'conflict', 'offline'];

/** Git on this computer is too old for linked computers. Many calls can end like this, and the owner has to do the same each time. */
const isOldGit = (error: unknown): boolean => error instanceof OrcError && (error.details as { reason?: unknown } | undefined)?.reason === 'git';

/**
 * The one way a hook tells the user a call failed: a translated message chosen by error
 * code. Never shows the error's own text, which can leak internals.
 */
export function useErrorToast() {
  const { t } = useTranslation();
  const { addToast } = useToast();

  const toastError = React.useCallback(
    (error: unknown, messages: useErrorToast.Messages = {}) => {
      if (isOldGit(error)) return addToast({ kind: 'error', message: t('errors.old_git', { version: MIN_LINK_GIT_VERSION }) });
      const code = error instanceof OrcError ? error.code : null;
      const key = code !== null && messages[code] ? messages[code] : code === null ? 'errors.code.unknown' : SPECIFIC_ERRORS.includes(code) ? `errors.specific.${code}` : `errors.code.${code}`;
      addToast({ kind: 'error', message: t(key) });
    },
    [addToast, t],
  );

  return { toastError };
}

export namespace useErrorToast {
  /** Texts by code, for a call where the usual one would say too little. */
  export type Messages = Partial<Record<ErrorCode, string>>;
}
