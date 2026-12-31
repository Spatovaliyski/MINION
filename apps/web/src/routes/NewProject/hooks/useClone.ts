import { cloneProblemSchema, OrcError, type CloneProblem, type CloneView } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** Often enough that the bar moves, and no more. */
const ASK_EVERY_MS = 700;

/**
 * The one clone of the PC. It belongs to the daemon, so it goes on when the page is left, and is
 * found again when the page comes back. `onDone` gets the folder of one that succeeded, once, and
 * whether this page saw it run.
 */
export const useClone: (
  enabled: boolean,
  onDone: (folder: string, wasSeen: boolean) => void,
) => {
  /** Running or failed. Null when there is none. */
  clone: CloneView | null;
  /** Where the next one could go. Empty until the PC has said. */
  suggestedParent: string;
  isCloning: boolean;
  starting: boolean;
  stopping: boolean;
  /** Why it could not start, or how it failed. */
  problem: CloneProblem | null;
  start: (clone: ProjectsService.NewClone) => Promise<void>;
  stop: () => Promise<void>;
  /** For when the owner changes what was wrong. */
  dismiss: () => void;
} = (enabled, onDone) => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new ProjectsService());
  const [clone, setClone] = React.useState<CloneView | null>(null);
  const [suggestedParent, setSuggestedParent] = React.useState('');
  const [refused, setRefused] = React.useState<CloneProblem | null>(null);
  const [starting, setStarting] = React.useState(false);
  const [stopping, setStopping] = React.useState(false);
  const done = React.useRef(onDone);
  /** Counts up when an answer that is still on its way is out of date. */
  const latest = React.useRef(0);
  const finished = React.useRef<string | null>(null);
  /** The one this page saw running. */
  const seen = React.useRef<string | null>(null);

  React.useEffect(() => {
    done.current = onDone;
  });

  const take = React.useCallback(
    (next: CloneView | null) => {
      if (next?.state !== 'done') {
        if (next?.state === 'cloning') seen.current = next.id;
        return setClone(next);
      }
      setClone(null);
      if (finished.current === next.id) return;
      finished.current = next.id;
      // Only forgets it. The folder stays.
      service.stopClone(next.id).catch(() => {});
      done.current(next.folder, seen.current === next.id);
    },
    [service],
  );

  const ask = React.useCallback(async () => {
    const mine = latest.current;
    try {
      const { clone: next, parent } = await service.clone();
      setSuggestedParent(parent);
      if (mine === latest.current) take(next);
    } catch {
      // The next one asks again, and the page says by itself when MINION can't be reached.
    }
  }, [service, take]);

  React.useEffect(() => {
    if (enabled) void ask();
  }, [enabled, ask]);

  const isCloning = clone?.state === 'cloning';
  useInterval(ask, isCloning ? ASK_EVERY_MS : null);

  const start = async (next: ProjectsService.NewClone) => {
    latest.current++;
    setStarting(true);
    setRefused(null);
    setClone(null);
    try {
      take(await service.startClone(next));
    } catch (error) {
      const known = error instanceof OrcError ? cloneProblemSchema.safeParse(error.details) : null;
      if (known?.success) setRefused(known.data);
      else toastError(error);
      // The one that is in the way shows up.
      if (error instanceof OrcError && error.code === 'busy') void ask();
    }
    setStarting(false);
  };

  const stop = async () => {
    if (!clone) return;
    latest.current++;
    setStopping(true);
    try {
      await service.stopClone(clone.id);
      setClone(null);
    } catch (error) {
      toastError(error);
    }
    setStopping(false);
  };

  const dismiss = () => {
    setRefused(null);
    if (clone?.state !== 'failed') return;
    setClone(null);
    service.stopClone(clone.id).catch(() => {});
  };

  return { clone, suggestedParent, isCloning, starting, stopping, problem: refused ?? clone?.problem ?? null, start, stop, dismiss };
};
