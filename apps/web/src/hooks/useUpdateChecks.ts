import type { DesktopCheck } from '@orc/contracts';
import { useToast, type ToastKind } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { desktopChecks } from 'utils/desktop';

const KINDS: Record<DesktopCheck['found'], ToastKind> = { nothing: 'success', update: 'info', unpublished: 'info', not_yet: 'info', error: 'error' };

/** Shows what came of "Check for updates" in the desktop app. Does nothing in a browser. */
export function useUpdateChecks() {
  const { t } = useTranslation();
  const { addToast } = useToast();

  React.useEffect(
    () =>
      desktopChecks()?.onCheck(check => {
        // A newer app can answer something this page doesn't know yet.
        const found = Object.hasOwn(KINDS, check.found) ? check.found : 'error';
        addToast({ kind: KINDS[found], message: t(`appMenu.check.${found}`, 'version' in check ? { version: check.version } : {}) });
      }),
    [t, addToast],
  );
}
