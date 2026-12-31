import type { InstallableName, InstallView } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { MachineService } from 'services/Machine';

/** Often enough that the bar moves, and no more. */
const ASK_EVERY_MS = 500;

/**
 * The one install of the PC. It belongs to the daemon, so it goes on when the page is left, and is
 * found again when the page comes back. `onDone` gets the program of one that this page saw succeed,
 * once. `enabled` is for the PC itself: elsewhere the daemon refuses to say.
 */
export const useInstall: (
  enabled: boolean,
  onDone: (name: InstallableName) => void,
) => {
  /** Running or failed. Null when there is none. */
  install: InstallView | null;
  isInstalling: boolean;
  starting: boolean;
  stopping: boolean;
  /** False when it could not even begin. */
  start: (name: InstallableName) => Promise<boolean>;
  /** Also forgets one that failed. */
  stop: () => Promise<void>;
} = (enabled, onDone) => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new MachineService());
  const [install, setInstall] = React.useState<InstallView | null>(null);
  const [starting, setStarting] = React.useState(false);
  const [stopping, setStopping] = React.useState(false);
  const done = React.useRef(onDone);
  /** Counts up when an answer that is still on its way is out of date. */
  const latest = React.useRef(0);
  /** The one this page saw running. An older one that is done is no news. */
  const seen = React.useRef<string | null>(null);

  React.useEffect(() => {
    done.current = onDone;
  });

  const take = React.useCallback((next: InstallView | null) => {
    if (next?.state !== 'done') {
      if (next?.state === 'installing') seen.current = next.id;
      return setInstall(next);
    }
    setInstall(null);
    if (seen.current !== next.id) return;
    seen.current = null;
    done.current(next.name);
  }, []);

  const ask = React.useCallback(async () => {
    const mine = latest.current;
    try {
      const next = await service.install();
      if (mine === latest.current) take(next);
    } catch {
      // The next one asks again, and the page says by itself when MINION can't be reached.
    }
  }, [service, take]);

  React.useEffect(() => {
    if (enabled) void ask();
  }, [enabled, ask]);

  const isInstalling = install?.state === 'installing';
  useInterval(ask, isInstalling ? ASK_EVERY_MS : null);

  const start = async (name: InstallableName) => {
    latest.current++;
    let hasBegun = false;
    setStarting(true);
    try {
      take(await service.startInstall(name));
      hasBegun = true;
    } catch (error) {
      toastError(error);
      // The one that is in the way shows up.
      void ask();
    }
    setStarting(false);
    return hasBegun;
  };

  const stop = async () => {
    if (!install) return;
    latest.current++;
    setStopping(true);
    try {
      await service.stopInstall(install.id);
      setInstall(null);
    } catch (error) {
      toastError(error);
    }
    setStopping(false);
  };

  return { install, isInstalling, starting, stopping, start, stop };
};
