import type { InstallableName } from '@orc/contracts';
import { useInstall } from 'hooks/useInstall';
import * as React from 'react';

/**
 * Installs several programs one after another, because the PC does one at a time. The order is the
 * page's. An install that was going on when the page was opened is shown too, as a list of one.
 * `onDone` gets the last program once all are there.
 */
export const useInstallQueue = (enabled: boolean, { onInstalled, onDone }: useInstallQueue.Listeners) => {
  /** The one that runs or failed, then those that wait. Empty while nothing was asked for here. */
  const [names, setNames] = React.useState<readonly InstallableName[]>([]);
  const [hasFailedToStart, setFailedToStart] = React.useState(false);

  const begin = async (next: readonly InstallableName[]) => {
    setFailedToStart(false);
    setNames(next);
    if (!(await start(next[0]!))) setFailedToStart(true);
  };

  const { install, isInstalling, starting, stopping, start, stop } = useInstall(enabled, name => {
    onInstalled();
    const rest = names.filter(other => other !== name);
    if (rest.length > 0) return void begin(rest);
    setNames([]);
    onDone(name);
  });

  return {
    /** Running or failed. */
    install,
    waiting: names.filter(name => name !== install?.name),
    /** Something is being installed or has to be decided about, so the page shows how far it is. */
    isActive: isInstalling || names.length > 0,
    hasFailed: !isInstalling && !starting && (hasFailedToStart || install?.state === 'failed'),
    stopping,
    begin,
    retry: () => begin(names),
    /** What is there stays. The rest is forgotten. */
    stop: async () => {
      if (install) await stop();
      setFailedToStart(false);
      setNames([]);
    },
  };
};

export namespace useInstallQueue {
  export interface Listeners {
    /** After each one: the PC has another program than before. */
    onInstalled: () => void;
    onDone: (last: InstallableName) => void;
  }
}
