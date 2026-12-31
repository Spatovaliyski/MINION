import type { Id } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { ProjectSettingsService } from '../services/ProjectSettings';

/** Reads something about the project when the page opens. `get` null: don't ask. */
export function useRead<T>(get: (() => Promise<T>) | null) {
  const { toastError } = useErrorToast();
  const [state, setState] = React.useState<{ value: T | null; loading: boolean; error: boolean }>({ value: null, loading: get !== null, error: false });
  const [version, setVersion] = React.useState(0);
  // Kept in a ref, so a new function on every render doesn't read again.
  const latest = React.useRef(get);
  latest.current = get;
  const isWanted = get !== null;

  React.useEffect(() => {
    if (!isWanted) return;
    let cancelled = false;
    const load = async () => {
      setState(current => ({ ...current, loading: true, error: false }));
      try {
        const value = await latest.current!();
        if (!cancelled) setState({ value, loading: false, error: false });
      } catch (error) {
        if (cancelled) return;
        setState({ value: null, loading: false, error: true });
        toastError(error);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [isWanted, version, toastError]);

  const refetch = React.useCallback(() => setVersion(current => current + 1), []);
  return { ...state, refetch };
}

/** minion.json on the base branch, which is where the checks are defined. */
export const useProjectConfig: (projectId: Id) => ReturnType<typeof useRead<ProjectSettingsService.Config>> = projectId => {
  const [service] = React.useState(() => new ProjectSettingsService());
  return useRead(() => service.config(projectId));
};

/** Ignored files in the owner's checkout. Only the PC may ask. */
export const useCopyCandidates: (projectId: Id, isLocal: boolean) => ReturnType<typeof useRead<string[]>> = (projectId, isLocal) => {
  const [service] = React.useState(() => new ProjectSettingsService());
  return useRead(isLocal ? () => service.copyFileCandidates(projectId) : null);
};
