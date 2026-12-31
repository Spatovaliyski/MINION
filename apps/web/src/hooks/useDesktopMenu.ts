import type { DesktopAction, DesktopMenuState } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { desktopMenu } from 'utils/desktop';

/**
 * The desktop app's menu. `isThere` is false in a browser and on a phone. `state` is what the app
 * last said: null until `refresh`, and while the window switches computers. `refresh` belongs to
 * opening the menu, because the tray can change a setting too.
 */
export const useDesktopMenu: () => {
  isThere: boolean;
  state: DesktopMenuState | null;
  refresh: () => Promise<void>;
  act: (action: DesktopAction) => Promise<void>;
} = () => {
  const [bridge] = React.useState(desktopMenu);
  const [state, setState] = React.useState<DesktopMenuState | null>(null);
  const { toastError } = useErrorToast();

  const refresh = React.useCallback(async () => {
    try {
      setState((await bridge?.menu()) ?? null);
    } catch (error) {
      toastError(error);
    }
  }, [bridge, toastError]);

  const act = React.useCallback(
    async (action: DesktopAction) => {
      try {
        await bridge?.act(action);
      } catch (error) {
        toastError(error);
      }
    },
    [bridge, toastError],
  );

  return { isThere: bridge !== null, state, refresh, act };
};
