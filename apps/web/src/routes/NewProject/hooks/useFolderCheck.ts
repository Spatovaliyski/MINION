import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** After the last key. A path that is being typed is no folder most of the time. */
const PAUSE_MS = 500;

/**
 * Says whether a folder can become a project as soon as it is named, so that nothing has to be
 * pressed to find out. `refuse` gets why it can't. `check` looks again, for when the folder changed.
 * While it isn't `enabled`, what was found stays.
 */
export const useFolderCheck = (enabled: boolean, folder: ProjectsService.Folder, refuse: (error: unknown) => void) => {
  const [service] = React.useState(() => new ProjectsService());
  const [answer, setAnswer] = React.useState<{ question: string; found: ProjectsService.FoundFolder | null } | null>(null);
  const [version, setVersion] = React.useState(0);
  const [checking, setChecking] = React.useState(false);
  const refused = React.useRef(refuse);
  const { rootPath, baseBranch } = folder;
  const question = JSON.stringify([rootPath, baseBranch, version]);
  const isAnswered = answer?.question === question;

  React.useEffect(() => {
    refused.current = refuse;
  });

  React.useEffect(() => {
    if (!enabled || rootPath === '' || isAnswered) return;
    let isStale = false;
    const timer = setTimeout(async () => {
      setChecking(true);
      let found: ProjectsService.FoundFolder | null = null;
      try {
        found = await service.check({ rootPath, baseBranch });
      } catch (error) {
        if (!isStale) refused.current(error);
      }
      if (isStale) return;
      setAnswer({ question, found });
      setChecking(false);
    }, PAUSE_MS);
    return () => {
      isStale = true;
      clearTimeout(timer);
      setChecking(false);
    };
  }, [enabled, question, isAnswered, service]);

  return { found: isAnswered ? answer.found : null, checking, check: () => setVersion(current => current + 1) };
};
