import type { Id } from '@orc/contracts';
import { useLocation, useSearchParams, type To } from 'react-router';

const PARAM = 'task';

/**
 * The task panel is part of the address, so it can be linked, reloaded and left with the back
 * button. It opens over whatever page is on screen, which stays as it is.
 */
export function useTaskAddress() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();

  const withTask = (taskId: Id | null): To => {
    const next = new URLSearchParams(params);
    if (taskId === null) next.delete(PARAM);
    else next.set(PARAM, taskId);
    return { pathname, search: next.toString() };
  };

  return {
    /** The task that is open, or null. */
    taskId: params.get(PARAM),
    /** The address of this page with the task open over it. */
    linkTo: (taskId: Id): To => withTask(taskId),
    /** The address of this page without it. */
    closed: withTask(null),
  };
}
