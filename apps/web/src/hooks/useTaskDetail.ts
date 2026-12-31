import { OrcError, type ErrorCode, type Id, type TaskDetail } from '@orc/contracts';
import * as React from 'react';
import { TasksService } from 'services/Tasks';

/**
 * Everything about one task. It isn't part of the event stream, so the caller asks for it again
 * with `refetch` when the live data says that something happened. That keeps the old answer
 * until the new one is there, and resolves null when it failed: being offline is said elsewhere.
 * A first load that fails ends up in `error`, because the panel then has nothing else to show.
 */
export const useTaskDetail: (taskId: Id) => {
  detail: TaskDetail | null;
  error: ErrorCode | null;
  refetch: () => Promise<TaskDetail | null>;
} = taskId => {
  const [service] = React.useState(() => new TasksService());
  const [state, setState] = React.useState<{ taskId: Id; detail: TaskDetail | null; error: ErrorCode | null }>({ taskId, detail: null, error: null });
  // Several reads can be under way at once; only the newest may answer.
  const latest = React.useRef(0);

  const refetch = React.useCallback(async () => {
    const read = ++latest.current;
    try {
      const detail = await service.detail(taskId);
      if (read === latest.current) setState({ taskId, detail, error: null });
      return detail;
    } catch (error) {
      const code = error instanceof OrcError ? error.code : 'internal';
      if (read === latest.current) setState(current => ({ taskId, detail: current.taskId === taskId ? current.detail : null, error: code }));
      return null;
    }
  }, [service, taskId]);

  React.useEffect(() => {
    void refetch();
    return () => {
      latest.current++;
    };
  }, [refetch]);

  return state.taskId === taskId ? { detail: state.detail, error: state.error, refetch } : { detail: null, error: null, refetch };
};
