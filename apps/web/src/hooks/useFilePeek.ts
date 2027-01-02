import type { Id } from '@orc/contracts';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';
import { deskOf } from 'utils/fileDesk';

/** Who only passes by on the way to another file doesn't rest this long. */
const REST_MS = 150;

/**
 * Reads a file already when the pointer or the keys rest on it, so that it is there when it is opened. One at a time. Call it with
 * null when they leave.
 */
export const useFilePeek = (projectId: Id, taskId: Id | null): ((path: string | null) => void) => {
  const [service] = React.useState(() => new ProjectsService());
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const isReading = React.useRef(false);

  React.useEffect(() => () => clearTimeout(timer.current), []);

  return React.useCallback(
    path => {
      clearTimeout(timer.current);
      const desk = deskOf(projectId, taskId);
      if (path === null || desk.has(path)) return;
      timer.current = setTimeout(async () => {
        if (isReading.current || desk.has(path)) return;
        isReading.current = true;
        // Whoever opens it is told what is wrong with it.
        const file = await service.readFile(projectId, { taskId: taskId ?? undefined, tree: desk.read().tree?.sha, path }).catch(() => null);
        isReading.current = false;
        if (file) desk.offer(path, file);
      }, REST_MS);
    },
    [service, projectId, taskId],
  );
};
