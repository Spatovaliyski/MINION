import type { SetupView } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { MachineService } from 'services/Machine';

/** Which programs the PC has. `refetch` checks again, for example after installing one. */
export const useSetup: () => { setup: SetupView | null; loading: boolean; error: boolean; refetch: () => void } = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new MachineService());
  const [setup, setSetup] = React.useState<SetupView | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(false);
      try {
        const next = await service.setup();
        if (!cancelled) setSetup(next);
      } catch (error) {
        if (!cancelled) {
          setSetup(null);
          setError(true);
          toastError(error);
        }
      }
      if (!cancelled) setLoading(false);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [service, toastError, version]);

  const refetch = React.useCallback(() => setVersion(current => current + 1), []);
  return { setup, loading, error, refetch };
};
