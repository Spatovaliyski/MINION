import { isWithLead, type ApprovalView, type HoldView, type QuestionView, type TaskView } from '@orc/contracts';
import type { OverviewData } from './liveViews';
import { isLeftBehind } from './machines';
import { isOver, isYoursToClose, isYoursToRevise, isYoursToUnblock } from './taskStatus';

/** Why a task can't go on without the owner. */
export type OwnerNeed =
  | { kind: 'question'; question: QuestionView }
  | { kind: 'approval'; approval: ApprovalView }
  | { kind: 'merge'; approval: ApprovalView }
  /** Finished work that uncommitted changes in the owner's own checkout keep out of the base branch. */
  | { kind: 'blocked'; hold: HoldView }
  /** It can't start, because a task it waits for was cancelled. */
  | { kind: 'stuck' }
  /** Its helper is gone and its work is not approved, so it may not run here by itself. */
  | { kind: 'left' }
  /** A report, or a result without a change, that the owner reviews. */
  | { kind: 'close' }
  /** Its merge was declined, and the Manager isn't asked about it. */
  | { kind: 'declined' }
  | { kind: 'failed' };

type Views = Pick<OverviewData, 'approvals' | 'questions' | 'holds'>;

/**
 * What the owner has to do before this task moves on, or null. The task's state alone doesn't
 * say it: a task with an open question is `ready`, and one with an open approval `running`.
 */
export const ownerNeed = (task: Pick<TaskView, 'id' | 'kind' | 'state' | 'headSha' | 'lastError' | 'wait' | 'reportsToOwner' | 'leadReviews'>, { approvals, questions, holds }: Views): OwnerNeed | null => {
  if (task.state === 'needs_owner') return { kind: 'failed' };
  if (isOver(task)) return null;
  const question = questions.find(row => row.audience === 'owner' && row.answer === null && row.taskIds.includes(task.id));
  if (question) return { kind: 'question', question };
  const approval = approvals.find(row => row.taskId === task.id && !isWithLead(row));
  if (approval) return { kind: approval.detail.kind === 'merge' ? 'merge' : 'approval', approval };
  if (isYoursToUnblock(task)) return { kind: 'stuck' };
  if (isLeftBehind(task)) return { kind: 'left' };
  if (isYoursToClose(task)) return { kind: 'close' };
  if (isYoursToRevise(task)) return { kind: 'declined' };
  // With an end, the app tries again by itself and the owner has nothing to do.
  const hold = holds.find(row => row.kind === 'base_blocked' && row.taskId === task.id && row.expiresAt === null);
  return hold ? { kind: 'blocked', hold } : null;
};
