import type { Id, ToolOutput } from '@orc/contracts';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { SessionsService } from 'services/Sessions';

/** A command prints while it runs, and its output isn't part of the event stream. */
const FOLLOW_MS = 2000;

/** The end of what a step printed. Read again while it runs, and once more when it has ended. */
export const useToolOutput: (turnId: Id, callId: string, isRunning: boolean) => { output: ToolOutput | null; error: boolean } = (turnId, callId, isRunning) => {
  const [service] = React.useState(() => new SessionsService());
  const [output, setOutput] = React.useState<ToolOutput | null>(null);
  const [error, setError] = React.useState(false);
  const latest = React.useRef(0);

  const load = React.useCallback(async () => {
    const read = ++latest.current;
    try {
      const next = await service.toolOutput(turnId, callId);
      if (read !== latest.current) return;
      setOutput(next);
      setError(false);
    } catch {
      // Told in place: the output is the only thing missing.
      if (read === latest.current) setError(true);
    }
  }, [service, turnId, callId]);

  React.useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [load, isRunning]);
  useInterval(load, isRunning ? FOLLOW_MS : null);

  return { output, error };
};
