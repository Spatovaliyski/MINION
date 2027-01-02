import { OrcError, type Id, type TaskAction } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { DecisionsService } from 'services/Decisions';
import { TasksService } from 'services/Tasks';

/**
 * stale: something newer exists than what was approved. changed: the task to close has a folder or
 * branch that is not as handed in. Nothing happened either way, and the caller says so.
 */
export type ActOutcome = 'done' | 'stale' | 'changed' | 'failed';

/** What the owner can do with tasks. Every failure except `stale` and `changed` is told in a toast. */
export const useTaskActions: () => {
  busy: boolean;
  act: (taskId: Id, action: TaskAction) => Promise<ActOutcome>;
  /** Resolves false when it failed. */
  create: (projectId: Id, task: TasksService.NewTask) => Promise<boolean>;
  /** Replaces what the task waits for. */
  setDependencies: (taskId: Id, dependsOn: Id[]) => Promise<boolean>;
  /** Into the backlog or out of it. */
  setBacklog: (taskId: Id, backlog: boolean) => Promise<boolean>;
  /** Where it runs, see `TasksService.setPlace`. */
  setPlace: (taskId: Id, runsOn: Id | null) => Promise<boolean>;
  /** Off the board, or back on it. Without `taskIds` all that are over. Resolves with how many, or null when it failed. */
  clear: (projectId: Id, cleared: boolean, taskIds?: Id[]) => Promise<number | null>;
} = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new TasksService());
  const [decisions] = React.useState(() => new DecisionsService());

  return {
    busy,
    act: async (taskId, action) => {
      const result = await run(async (): Promise<ActOutcome> => {
        try {
          await decisions.act(taskId, action);
          return 'done';
        } catch (error) {
          if (error instanceof OrcError && error.code === 'stale') return 'stale';
          if (error instanceof OrcError && error.code === 'conflict' && action.action === 'close') return 'changed';
          throw error;
        }
      });
      return result?.value ?? 'failed';
    },
    create: async (projectId, task) => (await run(() => service.create(projectId, task))) !== null,
    setDependencies: async (taskId, dependsOn) => (await run(() => service.setDependencies(taskId, dependsOn))) !== null,
    setBacklog: async (taskId, backlog) => (await run(() => service.setBacklog(taskId, backlog))) !== null,
    setPlace: async (taskId, runsOn) => (await run(() => service.setPlace(taskId, runsOn))) !== null,
    clear: async (projectId, cleared, taskIds) => (await run(() => service.clear(projectId, cleared, taskIds)))?.value ?? null,
  };
};
