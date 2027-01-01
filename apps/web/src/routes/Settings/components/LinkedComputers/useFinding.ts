import type { FoundMachine } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { LinkService } from 'services/Link';

const POLL_MS = 1000;

/** Looks for computers that show a code: once when the caller mounts, which a press of the owner leads to, and then on `look`. */
export const useFinding: () => { found: readonly FoundMachine[]; looking: boolean; look: () => Promise<void> } = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new LinkService());
  const [found, setFound] = React.useState<readonly FoundMachine[]>([]);
  const [looking, setLooking] = React.useState(true);
  const mounted = React.useRef(true);

  const look = React.useCallback(async () => {
    setLooking(true);
    try {
      const { endsAt, machines } = await service.find();
      if (!mounted.current) return;
      setFound(machines);
      setLooking(endsAt !== null);
    } catch (error) {
      if (!mounted.current) return;
      setLooking(false);
      toastError(error);
    }
  }, [service, toastError]);

  React.useEffect(() => {
    mounted.current = true;
    void look();
    return () => {
      mounted.current = false;
    };
  }, [look]);

  useInterval(
    async () => {
      // Typing the address works without this, so a failure only ends the search.
      const next = await service.found().catch(() => null);
      if (!mounted.current) return;
      if (next) setFound(next.machines);
      setLooking(next !== null && next.endsAt !== null);
    },
    looking ? POLL_MS : null,
  );

  return { found, looking, look };
};
