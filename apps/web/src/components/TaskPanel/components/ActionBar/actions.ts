import type { TaskView } from '@orc/contracts';
import type { OwnerNeed } from 'utils/ownerNeed';
import { isUnchanged } from 'utils/taskStatus';

export type Action = 'approve' | 'accept' | 'close' | 'changes' | 'retry' | 'merge_again' | 'cancel' | 'discard' | 'take_back' | 'to_backlog' | 'from_backlog';

/** What the owner can do in the task's state, the most likely choice last, where the thumb is. `isBlocked`: something keeps its merge. `isTakenBack`: another task takes it back, or has. */
export const actionsFor = (task: Pick<TaskView, 'kind' | 'state' | 'headSha' | 'mergeSha' | 'branch' | 'backlog'>, need: OwnerNeed | null, isBlocked = false, isTakenBack = false): Action[] => {
  switch (task.state) {
    case 'ready':
      return ['cancel', task.backlog ? 'from_backlog' : 'to_backlog'];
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
      return isTakenBack ? [] : ['take_back'];
    case 'closed':
    case 'accepted':
      return [];
  }
};
