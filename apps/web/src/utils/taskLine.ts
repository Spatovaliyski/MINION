import type { ApprovalView, GateRunView, HoldView, Ms, ProjectView, SessionView, SystemView, TaskView, WaitReason } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { formatAge } from './dateFormat';
import { isYoursToReview } from './taskStatus';
import type { OwnerNeed } from './ownerNeed';
import { formatUntil, missingEnd } from './waitText';

/** Words of the app are keys, words of an agent or the daemon come as they are. */
export type Line = { key: string; values?: Record<string, string> } | { text: string };

export const lineText = (line: Line, t: TFunction): string => ('text' in line ? line.text : t(line.key, line.values ?? {}));

/** Why something waits, each with its end when that is known. */
export const waitLines = (reasons: readonly WaitReason[], now: Ms): Line[] =>
  reasons.map(reason => {
    const end = missingEnd(reason, now);
    return end === null ? { text: reason.text } : { key: 'board.line.until', values: { reason: reason.text, time: end } };
  });

/** What a task's line is made from, all of it from the project of the task. */
interface Views {
  project: Pick<ProjectView, 'leadPausedReason' | 'leadWait'>;
  tasks: readonly TaskView[];
  gateRuns: readonly GateRunView[];
  holds: readonly HoldView[];
  approvals: readonly ApprovalView[];
}

const isChecking = ({ id }: Pick<TaskView, 'id'>, gateRuns: readonly GateRunView[]) => gateRuns.find(run => run.taskId === id && run.status === 'running');

/** What keeps a check or a merge. Questions, and files in the way, keep only a merge. */
const holdOf = ({ id, state }: TaskView, holds: readonly HoldView[]): HoldView | undefined =>
  holds.find(hold => (hold.taskId === id || hold.taskId === null) && (state === 'merging' || hold.kind === 'owner_paused' || hold.kind === 'owner_testing'));

/** The one whose turn it is to merge, if that isn't this one: a project merges one task at a time. */
const mergesFirst = (task: TaskView, { tasks, gateRuns, holds, approvals }: Views): TaskView | undefined => {
  // One that waits for the owner lets the others pass.
  const others = tasks.filter(
    other => other.id !== task.id && other.state === 'merging' && !holdOf(other, holds) && !approvals.some(approval => approval.taskId === other.id),
  );
  // A merge commit is made only when it is a task's turn.
  return others.find(other => isChecking(other, gateRuns)) ?? (task.mergeSha === null ? others.find(other => other.mergeSha !== null) : undefined);
};

/**
 * Why a task doesn't move right now although nobody has to do anything about it. Empty when it
 * moves. For checks and merges the daemon only says what they wait for on this computer. The rest
 * follows from what else is going on.
 */
export const waitOf = (task: TaskView, views: Views, system: SystemView | null, now: Ms): Line[] => {
  if (task.state === 'ready') return waitLines(task.wait, now);
  if (task.state === 'review') {
    if (task.lastError !== null) return [{ key: 'board.wait.declined' }];
    if (isYoursToReview(task)) return [];
    const { leadPausedReason, leadWait } = views.project;
    if (leadPausedReason !== null) return [{ key: 'board.wait.manager_paused', values: { reason: leadPausedReason } }];
    return leadWait.map(({ text }) => ({ key: 'board.wait.manager', values: { reason: text } }));
  }
  if ((task.state !== 'verifying' && task.state !== 'merging') || isChecking(task, views.gateRuns)) return [];
  const hold = holdOf(task, views.holds);
  if (hold?.kind === 'base_blocked') return [{ text: hold.reason }];
  if (hold) {
    const reason = `board.wait.${hold.kind}`;
    return [hold.expiresAt === null ? { key: reason } : { key: `${reason}_until`, values: { time: formatUntil(hold.expiresAt, now) } }];
  }
  const first = task.state === 'merging' ? mergesFirst(task, views) : undefined;
  if (first) return [{ key: 'board.wait.turn', values: { title: first.title } }];
  if (task.wait.length > 0) return waitLines(task.wait, now);
  // The numbers of the computer come a little later or earlier than the task.
  if (system?.resourceBlock) return [{ text: system.resourceBlock.text }];
  const worker = system?.slots.worker;
  return worker && worker.inUse >= worker.total ? [{ key: 'board.wait.slot', values: { total: String(worker.total) } }] : [];
};

/** What the owner does with a result that is theirs to end. */
export const closeLine = ({ kind }: Pick<TaskView, 'kind'>): string => (kind === 'report' ? 'board.line.accept' : 'board.line.close');

/**
 * The one line that says how a task stands: what the owner has to do, why it waits and until
 * when, or what is being done. Never a guess at progress.
 */
export const taskLine = (task: TaskView, need: OwnerNeed | null, views: Views, system: SystemView | null, now: Ms): Line[] => {
  switch (need?.kind) {
    case 'question':
      return [{ text: need.question.body }];
    case 'approval':
      return [{ text: need.approval.title }];
    case 'merge':
      return [{ key: 'board.line.merge' }];
    case 'close':
      return [{ key: closeLine(task) }];
    case 'declined':
      return [{ key: 'board.wait.declined' }];
    case 'blocked':
      return [need.hold.reason.trim() ? { text: need.hold.reason } : { key: 'board.line.blocked' }];
    case 'failed':
      return [task.lastError ? { text: task.lastError } : { key: 'board.line.failed' }];
  }
  const waits = waitOf(task, views, system, now);
  if (waits.length > 0) return waits;
  switch (task.state) {
    case 'ready':
      return [{ key: 'board.line.starting' }];
    case 'running':
      return [task.progressNote ? { text: task.progressNote } : { key: 'board.line.working' }];
    case 'verifying':
    case 'merging': {
      const running = isChecking(task, views.gateRuns);
      const line = task.state === 'merging' ? 'board.line.merging' : 'board.line.checking';
      return [running ? { key: `${line}_now`, values: { name: running.gate } } : { key: line }];
    }
    case 'review':
      return [{ key: 'board.line.review' }];
    case 'merged':
    case 'accepted':
      return [{ key: `board.line.${task.state}`, values: { age: formatAge(task.updatedAt, now) } }];
    case 'closed':
      return [{ key: 'board.line.closed' }];
    default:
      return [{ key: 'board.line.cancelled' }];
  }
};

/** What they would only repeat stands right above them on a card. */
const REPEATS_STATE = ['board.line.working', 'board.line.cancelled'];

/** The lines for a card, which says the state itself: one that only says it again is left out. */
export const cardLines = (lines: readonly Line[]): Line[] => lines.filter(line => !('key' in line && REPEATS_STATE.includes(line.key)));

/** Since when somebody has been working on it. Null while nobody is. */
export const workingSince = (task: Pick<TaskView, 'sessionId'>, sessions: readonly SessionView[]): Ms | null =>
  sessions.find(session => session.id === task.sessionId)?.runningTurn?.startedAt ?? null;
