import { isWithLead, type ApprovalView, type HoldView, type Id, type Note, type ProjectView, type QuestionView, type TaskView, type WaitReason } from '@orc/contracts';
import type { OverviewData } from './liveViews';
import { isYoursToClose, isYoursToRevise, isYoursToUnblock } from './taskStatus';

/** One thing that waits for the owner. */
export type Attention = { key: string; projectId: Id | null } & (
  | { kind: 'question'; question: QuestionView }
  /** A command that would do harm. It is stopped until the owner decides. */
  | { kind: 'danger'; approval: ApprovalView }
  | { kind: 'approval'; approval: ApprovalView }
  | { kind: 'task'; task: TaskView }
  /** It waits for a task that was cancelled, and its role reports to the owner. */
  | { kind: 'stuck'; task: TaskView }
  /** It ended in a report or changed nothing, and its role reports to the owner. */
  | { kind: 'close'; task: TaskView }
  /** Its merge was declined, and its role reports to the owner. */
  | { kind: 'declined'; task: TaskView }
  /** Something in the owner's own folder keeps it. */
  | { kind: 'merge'; hold: HoldView }
  | { kind: 'lead'; project: ProjectView; reason: string }
  /** The conversation with another role stopped. */
  | { kind: 'role'; project: ProjectView; role: string; title: string; reason: string }
  | { kind: 'hold'; hold: HoldView }
  | { kind: 'note'; note: Note }
  | { kind: 'machine'; reason: WaitReason }
);

export type AttentionKind = Attention['kind'];

/** An agent that is about to do harm comes before all else. Then what stops the most work: a full disk stops everything, a hold was the owner's own choice, and nobody waits for a note. */
export const ATTENTION_ORDER: readonly AttentionKind[] = ['danger', 'machine', 'question', 'approval', 'task', 'stuck', 'close', 'declined', 'merge', 'lead', 'role', 'hold', 'note'];

export const isDangerous = ({ detail }: Pick<ApprovalView, 'detail'>): boolean => detail.kind === 'command' && detail.danger?.isCertain === true;

/**
 * Everything in all projects that only the owner can move on. Holds that belong to a question
 * are left out: answering it releases them, or it is the Manager's to answer. So are commands
 * that the Manager decides about, and merges that the app tries again by itself.
 * `notes` are the ones for all projects, where agents propose and the owner decides.
 */
export const attentionList = (overview: OverviewData, resourceBlock: WaitReason | null, notes: readonly Note[] = []): Attention[] => {
  const list: Attention[] = [
    ...(resourceBlock ? [{ key: 'machine', projectId: null, kind: 'machine' as const, reason: resourceBlock }] : []),
    ...overview.questions.map(question => ({ key: `question:${question.id}`, projectId: question.projectId, kind: 'question' as const, question })),
    ...overview.approvals.filter(approval => !isWithLead(approval)).map(approval => ({ key: `approval:${approval.id}`, projectId: approval.projectId, kind: isDangerous(approval) ? ('danger' as const) : ('approval' as const), approval })),
    ...overview.tasks
      .filter(task => task.state === 'needs_owner')
      .map(task => ({ key: `task:${task.id}`, projectId: task.projectId, kind: 'task' as const, task })),
    ...overview.tasks.filter(isYoursToUnblock).map(task => ({ key: `stuck:${task.id}`, projectId: task.projectId, kind: 'stuck' as const, task })),
    ...overview.tasks.filter(isYoursToClose).map(task => ({ key: `close:${task.id}`, projectId: task.projectId, kind: 'close' as const, task })),
    ...overview.tasks
      .filter(task => isYoursToRevise(task) && !overview.approvals.some(approval => approval.taskId === task.id))
      .map(task => ({ key: `declined:${task.id}`, projectId: task.projectId, kind: 'declined' as const, task })),
    ...overview.projects.flatMap(project =>
      project.leadPausedReason === null
        ? []
        : [{ key: `lead:${project.id}`, projectId: project.id, kind: 'lead' as const, project, reason: project.leadPausedReason }],
    ),
    ...overview.projects.flatMap(project =>
      project.roleChats.flatMap(({ role, title, pausedReason }) =>
        pausedReason === null ? [] : [{ key: `role:${project.id}/${role}`, projectId: project.id, kind: 'role' as const, project, role, title, reason: pausedReason }],
      ),
    ),
    ...overview.holds
      .filter(hold => hold.questionId === null && !(hold.kind === 'base_blocked' && hold.expiresAt !== null))
      .map(hold => ({ key: `hold:${hold.id}`, projectId: hold.projectId, kind: hold.kind === 'base_blocked' ? ('merge' as const) : ('hold' as const), hold })),
    ...notes
      .filter(note => !note.approved)
      .map(note => ({ key: `note:${note.id}`, projectId: note.author.by === 'agent' ? note.author.projectId : null, kind: 'note' as const, note })),
  ];
  return list.sort((a, b) => ATTENTION_ORDER.indexOf(a.kind) - ATTENTION_ORDER.indexOf(b.kind));
};
