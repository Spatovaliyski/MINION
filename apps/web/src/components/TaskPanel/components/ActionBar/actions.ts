import type { TaskView } from '@orc/contracts';
import type { OwnerNeed } from 'utils/ownerNeed';
import { isUnchanged } from 'utils/taskStatus';

export type Action = 'approve' | 'accept' | 'close' | 'changes' | 'retry' | 'merge_again' | 'cancel' | 'discard';

/** What the owner can do in the task's state, the most likely choice last, where the thumb is. `isBlocked`: something keeps its merge. */
export const actionsFor = (task: Pick<TaskView, 'kind' | 'state' | 'headSha' | 'mergeSha' | 'branch'>, need: OwnerNeed | null, isBlocked = false): Action[] => {
  switch (task.state) {
    case 'ready':
    case 'running':
    case 'verifying':
      return ['cancel'];
    case 'review':
      return ['cancel', 'changes', task.kind === 'report' ? 'accept' : isUnchanged(task) ? 'close' : 'approve'];
    case 'needs_owner':
      return ['cancel', 'retry'];
    case 'merging':
      // The merge itself can turn out to need the owner, for example because of a protected file.
      if (need?.kind === 'merge') return ['changes', 'approve'];
      // With a merge commit the project may already contain the work, so it can't be cancelled.
      return [...(task.mergeSha === null ? ['cancel' as const] : []), ...(isBlocked ? ['merge_again' as const] : [])];
    case 'cancelled':
      return task.branch === null ? [] : ['discard'];
    case 'merged':
    case 'closed':
    case 'accepted':
      return [];
  }
};
