import type { Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { TasksService } from 'services/Tasks';

/** Chooses who reviews one task: the Manager first, or the owner alone. It counts at once and resolves false when it failed. */
export const useReviewChoice: () => {
  busy: boolean;
  chooseForTask: (taskId: Id, leadReviews: boolean) => Promise<boolean>;
} = () => {
  const { busy, run } = useAction();
  const [tasks] = React.useState(() => new TasksService());

  return {
    busy,
    chooseForTask: async (taskId, leadReviews) => (await run(() => tasks.setLeadReviews(taskId, leadReviews))) !== null,
  };
};
