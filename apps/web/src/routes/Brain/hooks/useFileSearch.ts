import type { Id, ProjectSearchHit } from '@orc/contracts';
import * as React from 'react';
import { BrainService } from '../services/Brain';

/** Long enough to skip the letters in the middle of a word. */
const TYPING_MS = 250;
/** One letter is in nearly every file. */
const SHORTEST_QUERY = 2;

/**
 * Files of the project that fit the query, a moment after the last key. The hits of the query
 * before stay while the next ones are on their way. Null when nothing is being searched for.
 */
export const useFileSearch: (
  projectId: Id,
  query: string,
) => { hits: readonly ProjectSearchHit[] | null; loading: boolean; error: boolean } = (projectId, query) => {
  const [service] = React.useState(() => new BrainService());
  const [state, setState] = React.useState<{ query: string; hits: ProjectSearchHit[] | null; error: boolean }>({ query: '', hits: null, error: false });
  const wanted = query.trim();
  const isSearching = wanted.length >= SHORTEST_QUERY;

  React.useEffect(() => {
    if (!isSearching) return setState({ query: '', hits: null, error: false });
    const abort = new AbortController();
    const timer = setTimeout(() => {
      service.searchFiles(projectId, wanted, abort.signal).then(
        hits => {
          if (!abort.signal.aborted) setState({ query: wanted, hits, error: false });
        },
        () => {
          if (!abort.signal.aborted) setState({ query: wanted, hits: null, error: true });
        },
      );
    }, TYPING_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [service, projectId, wanted, isSearching]);

  return isSearching ? { hits: state.hits, loading: state.query !== wanted, error: state.error } : { hits: null, loading: false, error: false };
};
