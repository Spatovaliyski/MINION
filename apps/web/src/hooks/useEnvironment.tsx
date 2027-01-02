import type { SetupView } from '@orc/contracts';
import * as React from 'react';
import { MachineService } from 'services/Machine';

export interface Environment {
  /** Whether this page runs on the PC itself. Null while it isn't known. */
  isLocal: boolean | null;
  /** Of the computer that runs MINION, not of the browser. Null while it isn't known. */
  system: SetupView['system'] | null;
  /** Simulated agents and sample data. */
  isDemo: boolean;
}

const UNKNOWN: Environment = { isLocal: null, system: null, isDemo: false };

const EnvironmentContext = React.createContext<Environment>(UNKNOWN);

/**
 * Facts that don't change while the page is open. Fails soft: an unknown `isLocal` keeps
 * the actions of the PC off, and the daemon refuses them from elsewhere anyway.
 */
export function EnvironmentProvider({ children }: EnvironmentProvider.Props) {
  const [service] = React.useState(() => new MachineService());
  const [environment, setEnvironment] = React.useState(UNKNOWN);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [me, setup] = await Promise.allSettled([service.me(), service.setup()]);
      if (cancelled) return;
      setEnvironment({
        isLocal: me.status === 'fulfilled' ? me.value.local : null,
        system: setup.status === 'fulfilled' ? setup.value.system : null,
        isDemo: setup.status === 'fulfilled' && setup.value.demo,
      });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [service]);

  return <EnvironmentContext.Provider value={environment}>{children}</EnvironmentContext.Provider>;
}

export namespace EnvironmentProvider {
  export interface Props {
    children?: React.ReactNode;
  }
}

export const useEnvironment = (): Environment => React.useContext(EnvironmentContext);
