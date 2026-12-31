import { OrcError, SYSTEM_POLL_MS, type SystemView } from '@orc/contracts';
import { useInterval } from 'hooks/useInterval';
import { useConnection } from 'hooks/useLive';
import * as React from 'react';
import { MachineService } from 'services/Machine';

/** Enough to notice a full disk while the numbers are off screen, and cheap on mobile data. */
const IDLE_POLL_MS = 60_000;

type System = { system: SystemView | null; watch: () => () => void };

const SystemContext = React.createContext<System>({ system: null, watch: () => () => {} });

/**
 * Polls the machine once for every reader. Fails soft: the last numbers stay, and the
 * connection state says that the PC can't be reached.
 */
export function SystemProvider({ children }: SystemProvider.Props) {
  const { connection, reconnect } = useConnection();
  const [service] = React.useState(() => new MachineService());
  const [system, setSystem] = React.useState<SystemView | null>(null);
  const [watchers, setWatchers] = React.useState(0);
  const mounted = React.useRef(true);
  const isOnline = connection === 'online';

  const load = React.useCallback(async () => {
    if (document.visibilityState === 'hidden') return;
    try {
      const next = await service.system();
      if (mounted.current) setSystem(next);
    } catch (error) {
      // The socket can look open long after the PC went away; this request noticed.
      if (mounted.current && error instanceof OrcError && error.code === 'offline') reconnect();
    }
  }, [service, reconnect]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const isWatched = watchers > 0;
  React.useEffect(() => {
    if (isOnline) void load();
  }, [isOnline, isWatched, load]);
  useInterval(load, isOnline ? (isWatched ? SYSTEM_POLL_MS : IDLE_POLL_MS) : null);

  const watch = React.useCallback(() => {
    setWatchers(count => count + 1);
    return () => setWatchers(count => count - 1);
  }, []);
  const value = React.useMemo(() => ({ system, watch }), [system, watch]);

  return <SystemContext.Provider value={value}>{children}</SystemContext.Provider>;
}

export namespace SystemProvider {
  export interface Props {
    children?: React.ReactNode;
  }
}

/** The last known numbers, up to a minute old. Null until the first answer. */
export const useSystem = (): SystemView | null => React.useContext(SystemContext).system;

/** The same, renewed every few seconds while the caller is mounted. */
export const useLiveSystem = (): SystemView | null => {
  const { system, watch } = React.useContext(SystemContext);
  React.useEffect(watch, [watch]);
  return system;
};
