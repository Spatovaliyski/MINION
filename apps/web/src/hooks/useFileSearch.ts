import { OrcError, type ErrorCode, type Id } from '@orc/contracts';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';
import type { FileDesk, FileSearch } from 'utils/fileDesk';
import { randomKey } from 'utils/randomKey';

/** Between two letters, so that not each of them starts a search. */
const PAUSE_MS = 250;

/**
 * Looks for the text of this desk's search in all files, a moment after it was typed. What was found stays until the next answer is there.
 * `searching` names what is looked for now.
 */
export const useFileSearch = (projectId: Id, taskId: Id | null, desk: FileDesk, { text, matchCase, found }: FileSearch): { searching: string | null; error: ErrorCode | null; again: () => void } => {
  const [service] = React.useState(() => new ProjectsService());
  // The daemon ends the search before with it.
  const [reader] = React.useState(randomKey);
  const [round, setRound] = React.useState(0);
  const [failed, setFailed] = React.useState<{ wanted: string; code: ErrorCode } | null>(null);
  const wanted = `${matchCase} ${round} ${text}`;
  const isKnown = text === '' || (found !== null && found.text === text && found.matchCase === matchCase && !found.isOld);
  const error = failed?.wanted === wanted ? failed.code : null;

  const isNeeded = !isKnown && error === null;
  React.useEffect(() => {
    if (!isNeeded) return;
    const control = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const answer = await service.searchFiles(projectId, { taskId: taskId ?? undefined, text, matchCase, reader }, control.signal);
        if (!control.signal.aborted) desk.search({ found: { text, matchCase, in: answer, isOld: false } });
      } catch (reason) {
        if (!control.signal.aborted) setFailed({ wanted, code: reason instanceof OrcError ? reason.code : 'internal' });
      }
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [isNeeded, service, desk, projectId, taskId, text, matchCase, reader, wanted]);

  return {
    searching: isNeeded ? wanted : null,
    error,
    again: () => {
      desk.search({ found: found && { ...found, isOld: true } });
      setRound(round + 1);
    },
  };
};
