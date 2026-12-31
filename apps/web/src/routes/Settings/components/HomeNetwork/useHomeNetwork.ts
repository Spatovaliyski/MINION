import type { HomeNetwork } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useErrorToast } from 'hooks/useErrorToast';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { HomeNetworkService } from './HomeNetworkService';

/** It also changes without this page: the network comes and goes, and another tab can turn it off. */
const POLL_MS = 5000;
/** Opening it takes a moment only. */
const OPENING_POLL_MS = 1000;

/** How the home network address stands. The changes work only on the PC itself. */
export const useHomeNetwork: () => {
  home: HomeNetwork | null;
  error: boolean;
  busy: boolean;
  reload: () => Promise<void>;
  /** Also tries again after a failure. */
  turnOn: () => Promise<boolean>;
  turnOff: () => Promise<boolean>;
  /** All three resolve true once it is done. */
  renew: () => Promise<boolean>;
} = () => {
  const { toastError } = useErrorToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new HomeNetworkService());
  const [home, setHome] = React.useState<HomeNetwork | null>(null);
  const [error, setError] = React.useState(false);
  const mounted = React.useRef(true);
  /** Counts the changes, so that an answer from before one can't undo it on screen. */
  const changes = React.useRef(0);

  const reload = React.useCallback(async () => {
    try {
      const next = await service.state();
      if (!mounted.current) return;
      setHome(next);
      setError(false);
    } catch (error) {
      if (!mounted.current) return;
      setError(true);
      toastError(error);
    }
  }, [service, toastError]);

  React.useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  useInterval(
    async () => {
      const before = changes.current;
      // The next one asks again, so a failure needs no message every few seconds.
      const next = await service.state().catch(() => null);
      if (next && mounted.current && before === changes.current) {
        setHome(next);
        setError(false);
      }
    },
    busy ? null : home?.state === 'opening' ? OPENING_POLL_MS : POLL_MS,
  );

  const change = async (action: () => Promise<HomeNetwork>) => {
    changes.current += 1;
    const result = await run(action);
    if (!result) return false;
    if (mounted.current) {
      setHome(result.value);
      setError(false);
    }
    return true;
  };

  return {
    home,
    error,
    busy,
    reload,
    turnOn: () => change(() => service.turnOn()),
    turnOff: () => change(() => service.turnOff()),
    renew: () => change(() => service.renewCertificate()),
  };
};
