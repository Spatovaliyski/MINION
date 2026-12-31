import type { DesktopUpdate } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { desktopUpdates } from 'utils/desktop';

/**
 * A newer version of the desktop app. `update` is null in a browser and as long as there is none.
 * `install` relaunches into it, or opens its download page where the app can't replace itself.
 */
export const useDesktopUpdate: () => {
  update: Exclude<DesktopUpdate, { step: 'none' }> | null;
  install: () => Promise<void>;
} = () => {
  const [bridge] = React.useState(desktopUpdates);
  const [update, setUpdate] = React.useState<DesktopUpdate | null>(null);
  const { toastError } = useErrorToast();

  React.useEffect(() => {
    if (!bridge) return;
    let isStale = false;
    const stop = bridge.onUpdate(next => {
      isStale = true;
      setUpdate(next);
    });
    // Found before this page was there. Without an answer the app tells it once the page is open.
    bridge.menu().then(
      state => {
        if (!isStale) setUpdate(state?.update ?? null);
      },
      () => {},
    );
    return () => {
      isStale = true;
      stop();
    };
  }, [bridge]);

  const install = React.useCallback(async () => {
    try {
      await bridge?.act('update');
    } catch (error) {
      toastError(error);
    }
  }, [bridge, toastError]);

  return { update: update && update.step !== 'none' ? update : null, install };
};
