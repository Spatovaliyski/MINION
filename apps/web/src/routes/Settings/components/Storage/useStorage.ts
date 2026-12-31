import type { StorageView } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useErrorToast } from 'hooks/useErrorToast';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { StorageService } from './StorageService';

/** While a measurement or cleanup runs, someone is waiting for it to end. */
const BUSY_POLL_MS = 2_000;
/** The PC also measures and cleans on its own. */
const IDLE_POLL_MS = 60_000;

/**
 * The disk use as last measured, renewed while mounted. A failed renewal keeps the last numbers
 * quietly; `error` says there are none to show.
 */
export const useStorage: () => {
  view: StorageView | null;
  error: boolean;
  /** This page asked for a cleanup and waits for the answer. */
  cleaning: boolean;
  refetch: (options?: { silent?: boolean }) => Promise<void>;
  clean: () => Promise<void>;
} = () => {
  const { toastError } = useErrorToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new StorageService());
  const [view, setView] = React.useState<StorageView | null>(null);
  const [error, setError] = React.useState(false);
  const mounted = React.useRef(true);
  // Raised by a cleanup, so that an answer asked for before it can't bring back the old numbers.
  const generation = React.useRef(0);

  const refetch = React.useCallback(
    async ({ silent = false } = {}) => {
      const asked = generation.current;
      try {
        const next = await service.view();
        if (!mounted.current || asked !== generation.current) return;
        setView(next);
        setError(false);
      } catch (error) {
        if (!mounted.current) return;
        setError(true);
        if (!silent) toastError(error);
      }
    },
    [service, toastError],
  );

  React.useEffect(() => {
    mounted.current = true;
    void refetch();
    return () => {
      mounted.current = false;
    };
  }, [refetch]);

  const isWorking = view !== null && (view.busy || view.measuredAt === null);
  useInterval(() => refetch({ silent: true }), busy || view === null ? null : isWorking ? BUSY_POLL_MS : IDLE_POLL_MS);

  const clean = async () => {
    const done = await run(() => {
      generation.current += 1;
      return service.clean();
    });
    if (!done || !mounted.current) return;
    generation.current += 1;
    setView(done.value);
    setError(false);
  };

  return { view, error: error && view === null, cleaning: busy, refetch, clean };
};
