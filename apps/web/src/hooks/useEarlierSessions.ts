import type { Id, SessionView } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** One request per pause in typing, not per letter. */
const SEARCH_DELAY_MS = 250;

/**
 * Ended and archived sessions of the given projects, by project. Loads only while `enabled`,
 * again when the search changes, and through `refetch` after something was archived.
 */
export const useEarlierSessions: (
  projectIds: readonly Id[],
  options: { enabled: boolean; search: string },
) => { sessions: Readonly<Record<Id, SessionView[]>>; loading: boolean; refetch: () => void } = (projectIds, { enabled, search }) => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new ProjectsService());
  const [sessions, setSessions] = React.useState<Record<Id, SessionView[]>>({});
  const [loading, setLoading] = React.useState(false);
  const [version, setVersion] = React.useState(0);
  // The list is a new array with every event; only its content matters.
  const ids = projectIds.join(' ');

  React.useEffect(() => {
    if (!enabled || ids === '') {
      setSessions({});
      return;
    }
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const lists = await Promise.all(ids.split(' ').map(async id => [id, await service.earlierSessions(id, search)] as const));
        if (!cancelled) setSessions(Object.fromEntries(lists));
      } catch (error) {
        if (!cancelled) {
          setSessions({});
          toastError(error);
        }
      }
      if (!cancelled) setLoading(false);
    };
    const timer = setTimeout(() => void load(), search === '' ? 0 : SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [service, toastError, ids, enabled, search, version]);

  const refetch = React.useCallback(() => setVersion(current => current + 1), []);
  return { sessions, loading, refetch };
};
