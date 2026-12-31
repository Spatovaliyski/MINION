import { OrcError, type BrainStatus, type ErrorCode, type Id, type ProjectGraph } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useConnection } from 'hooks/useLive';
import * as React from 'react';
import { BrainService } from '../services/Brain';

/** The same object while the content is the same, so an index without news doesn't redraw the map. */
const keepSame = (old: ProjectGraph | null, next: ProjectGraph | null) => (JSON.stringify(old) === JSON.stringify(next) ? old : next);

/**
 * The graph that belongs to `status`, the live state of the index. It is read again whenever
 * there is a new index, and stays on screen until then. `error` is set only while there is
 * nothing to show, and goes away by itself when the PC can be reached again.
 */
export const useProjectBrain: (
  projectId: Id,
  status: BrainStatus,
) => {
  /** Null before the first index and until the first answer. */
  graph: ProjectGraph | null;
  loading: boolean;
  error: ErrorCode | null;
  retry: () => void;
  /** True from the click until the PC has answered. After that `status` tells how it goes. */
  isStarting: boolean;
  reindex: () => Promise<void>;
} = (projectId, status) => {
  const [service] = React.useState(() => new BrainService());
  const { busy, run } = useAction();
  const isOnline = useConnection().connection === 'online';
  const [attempt, setAttempt] = React.useState(0);
  const [state, setState] = React.useState<{ key: string | null; graph: ProjectGraph | null; error: ErrorCode | null }>({ key: null, graph: null, error: null });
  const key = `${status.sha}:${status.indexedAt}`;
  const loaded = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (loaded.current === key) return;
    let cancelled = false;
    service.graph(projectId).then(
      graph => {
        if (cancelled) return;
        loaded.current = key;
        setState(current => ({ key, graph: keepSame(current.graph, graph), error: null }));
      },
      (error: unknown) => {
        if (!cancelled) setState(current => ({ ...current, error: error instanceof OrcError ? error.code : 'internal' }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [service, projectId, key, isOnline, attempt]);

  return {
    graph: state.graph,
    loading: state.key !== key && state.error === null,
    error: state.graph ? null : state.error,
    retry: () => {
      setState(current => ({ ...current, error: null }));
      setAttempt(count => count + 1);
    },
    isStarting: busy,
    reindex: async () => {
      await run(() => service.reindex(projectId));
    },
  };
};
