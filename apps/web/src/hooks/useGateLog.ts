import type { Id } from '@orc/contracts';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { TasksService } from 'services/Tasks';

/** A check prints while it runs, and its output isn't part of the event stream. */
const FOLLOW_MS = 3000;

/** The end of what a check printed. Read again while it runs, and once more when it has ended. */
export const useGateLog: (runId: Id, isRunning: boolean) => { log: TasksService.GateLog | null; error: boolean } = (runId, isRunning) => {
  const [service] = React.useState(() => new TasksService());
  const [log, setLog] = React.useState<TasksService.GateLog | null>(null);
  const [error, setError] = React.useState(false);
  const latest = React.useRef(0);

  const load = React.useCallback(async () => {
    const read = ++latest.current;
    try {
      const next = await service.gateLog(runId);
      if (read !== latest.current) return;
      setLog(next);
      setError(false);
    } catch {
      // Told in place: the log is the only thing missing.
      if (read === latest.current) setError(true);
    }
  }, [service, runId]);

  React.useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [load, isRunning]);
  useInterval(load, isRunning ? FOLLOW_MS : null);

  return { log, error };
};
