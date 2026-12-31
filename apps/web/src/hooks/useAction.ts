import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';

/**
 * Runs one change at a time for an event handler. `run` resolves with the result, or with
 * null after telling the user what failed or when another change is still running.
 */
export function useAction() {
  const { toastError } = useErrorToast();
  const [busy, setBusy] = React.useState(false);
  // Checked before React has rendered `busy`, so a double click can't slip through.
  const running = React.useRef(false);
  const mounted = React.useRef(true);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = React.useCallback(
    async <T,>(action: () => Promise<T>, messages?: useErrorToast.Messages): Promise<{ value: T } | null> => {
      if (running.current) return null;
      running.current = true;
      setBusy(true);
      try {
        return { value: await action() };
      } catch (error) {
        toastError(error, messages);
        return null;
      } finally {
        running.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [toastError],
  );

  return { busy, run };
}
