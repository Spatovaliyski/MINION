import { isWithLead, type AgentAddress, type ApprovalView, type Id, type Ms, type QuestionView, type TaskView } from '@orc/contracts';
import { isDangerous } from './attention';
import type { OverviewData } from './liveViews';
import type { MainNeed } from './mainNeed';
import { ownerNeed, type OwnerNeed } from './ownerNeed';

/** What a task that stands still needs, when no question and no approval says it already. */
export type TaskNeed = Exclude<OwnerNeed, { kind: 'question' | 'approval' | 'merge' }>;

/** One thing that waits for the owner's answer or decision above the message box. */
export type DockItem = { key: string; at: Ms } & (
  | { kind: 'approval'; approval: ApprovalView }
  | { kind: 'question'; question: QuestionView }
  | { kind: 'task'; task: TaskView; need: TaskNeed }
  | { kind: 'main'; need: MainNeed }
);

/** The chat of one agent, which shows only what that agent waits for. */
export interface AgentChat {
  address: AgentAddress;
  taskId: Id | null;
  /** The turn that runs in it, which tells whose an approval without a task is. */
  turnId: Id | null;
}

/** The same as the key of its row in the transcript. */
export const approvalKey = ({ id }: Pick<ApprovalView, 'id'>): string => `approval:${id}`;
export const questionKey = ({ id }: Pick<QuestionView, 'id'>): string => `question:${id}`;

const isOfAgent = ({ detail }: ApprovalView): boolean => detail.kind !== 'merge' && detail.kind !== 'push';

/** A dangerous command comes before all else. What stops a running agent is next, then what keeps work from going on, then what already stands still. Lower is earlier. */
export const urgencyOf = (item: DockItem): number => {
  if (item.kind === 'approval') return isDangerous(item.approval) ? 0 : isOfAgent(item.approval) ? 1 : 3;
  return item.kind === 'question' ? 2 : item.kind === 'main' ? 3 : 4;
};

/**
 * `chat`: null for the Manager's, where the owner looks for all of the project. `mains`: what is to decide
 * about the main computer. A project that is only offered has no chat here yet, so every Manager's shows it.
 */
export const dockItems = (views: Pick<OverviewData, 'approvals' | 'questions' | 'tasks' | 'holds'>, chat: AgentChat | null, mains: readonly MainNeed[] = []): DockItem[] => {
  const isHere = (approval: ApprovalView) => !isWithLead(approval) && (chat === null || (isOfAgent(approval) && (chat.taskId !== null ? approval.taskId === chat.taskId : approval.taskId === null && approval.turnId === chat.turnId)));
  const items: DockItem[] = [
    ...views.approvals.filter(isHere).map(approval => ({ key: approvalKey(approval), at: approval.createdAt, kind: 'approval' as const, approval })),
    ...views.questions
      .filter(({ audience, answer, askedBy }) => audience === 'owner' && answer === null && (chat === null || askedBy === chat.address))
      .map(question => ({ key: questionKey(question), at: question.createdAt, kind: 'question' as const, question })),
  ];
  items.push(...(chat === null ? mains : []).map(need => ({ key: need.key, at: need.at, kind: 'main' as const, need })));
  for (const task of chat === null ? views.tasks : []) {
    const need = ownerNeed(task, views);
    if (need === null || need.kind === 'question' || need.kind === 'approval' || need.kind === 'merge') continue;
    items.push({ key: `task:${task.id}`, at: task.updatedAt, kind: 'task', task, need });
  }
  return items.sort((a, b) => urgencyOf(a) - urgencyOf(b) || a.at - b.at);
};
