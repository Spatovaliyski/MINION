import type { ApprovalView, GateRunView, HoldView, Ms, ProjectView, SessionView, SystemView, TaskView, WaitReason } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { formatAge } from './dateFormat';
import { isParked, isYoursToReview } from './taskStatus';
import type { OwnerNeed } from './ownerNeed';
import { taskTodo } from './todoProgress';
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
  /** For the step that an agent is at. */
  sessions?: readonly SessionView[];
}

const isChecking = ({ id }: Pick<TaskView, 'id'>, gateRuns: readonly GateRunView[]) => gateRuns.find(run => run.taskId === id && run.status === 'running');

/** A gate has started and has to let an exclusive one of somebody else go first. */
const queueLines = ({ wait }: TaskView, now: Ms): Line[] => waitLines(wait.filter(({ code }) => code === 'queue'), now);

/** What keeps a check or a merge. Questions, and files in the way, keep only a merge. */
const holdOf = ({ id, state }: TaskView, holds: readonly HoldView[]): HoldView | undefined =>
  holds.find(hold => (hold.taskId === id || hold.taskId === null) && (state === 'merging' || hold.kind === 'owner_paused' || hold.kind === 'owner_testing'));

/** The tasks whose merge into the project is checked right now, with that check. One, or several on top of each other. */
const mergingNow = ({ tasks, gateRuns }: Pick<Views, 'tasks' | 'gateRuns'>): { round: TaskView[]; run: GateRunView | undefined } => {
  const merging = tasks.filter(({ state }) => state === 'merging');
  const last = merging.find(task => isChecking(task, gateRuns));
  if (!last) return { round: [], run: undefined };
  const run = isChecking(last, gateRuns);
  const round = [last];
  // Downwards: what lies above it in the stack is not part of this check.
  for (let at: TaskView | undefined = run?.sha === last.stackSha ? last : undefined; at && round.length <= merging.length; ) {
    const base: string | null = at.stackBaseSha;
    at = merging.find(task => task.stackSha === base);
    if (at) round.push(at);
  }
  return { round, run };
};

/** The ones that merge before this one, which joins the next round. Empty when nothing is before it. */
const mergesFirst = (task: TaskView, views: Views): TaskView[] => {
  const { round } = mergingNow(views);
  if (round.length > 0) return round.some(({ id }) => id === task.id) ? [] : round;
  if (task.mergeSha !== null || task.stackSha !== null) return [];
  // One that waits for the owner lets the others pass. A merge commit is made only when a task is in a round.
  const first = views.tasks.find(
    other =>
      other.id !== task.id &&
      other.state === 'merging' &&
      (other.mergeSha !== null || other.stackSha !== null) &&
      !holdOf(other, views.holds) &&
      !views.approvals.some(approval => approval.taskId === other.id),
  );
  if (!first) return [];
  return first.stackTopSha === null ? [first] : views.tasks.filter(other => other.state === 'merging' && other.stackTopSha === first.stackTopSha);
};

/**
 * Why a task doesn't move right now although nobody has to do anything about it. Empty when it
 * moves. For checks and merges the daemon only says what they wait for on this computer. The rest
 * follows from what else is going on.
 */
export const waitOf = (task: TaskView, views: Views, system: SystemView | null, now: Ms): Line[] => {
  // Whatever else it would wait for doesn't matter yet.
  if (isParked(task)) return [{ key: 'board.line.backlog' }];
  if (task.state === 'ready') return waitLines(task.wait, now);
  if (task.state === 'review') {
    if (task.lastError !== null) return [{ key: 'board.wait.declined' }];
    if (isYoursToReview(task)) return [];
    const { leadPausedReason, leadWait } = views.project;
    if (leadPausedReason !== null) return [{ key: 'board.wait.manager_paused', values: { reason: leadPausedReason } }];
    return leadWait.map(({ text }) => ({ key: 'board.wait.manager', values: { reason: text } }));
  }
  if (task.state !== 'verifying' && task.state !== 'merging') return [];
  if (isChecking(task, views.gateRuns)) return queueLines(task, now);
  if (views.approvals.some(({ taskId, detail }) => taskId === task.id && detail.kind === 'merge')) return [{ key: 'board.wait.approval' }];
  const hold = holdOf(task, views.holds);
  if (hold?.kind === 'base_blocked') return [{ text: hold.reason }];
  if (hold) {
    const reason = `board.wait.${hold.kind}`;
    return [hold.expiresAt === null ? { key: reason } : { key: `${reason}_until`, values: { time: formatUntil(hold.expiresAt, now) } }];
  }
  if (task.state === 'merging') {
    const { round } = mergingNow(views);
    // The first is the one with the check.
    if (round.some(({ id }) => id === task.id)) return queueLines(round[0]!, now);
    const first = mergesFirst(task, views);
    if (first.length === 1) return [{ key: 'board.wait.turn', values: { title: first[0]!.title } }];
    if (first.length > 1) return [{ key: 'board.wait.turn_many', values: { count: String(first.length) } }];
  }
  // A round has one check, and what that waits for is stored with one of its tasks.
  const partner = task.stackTopSha === null ? undefined : views.tasks.find(other => other.state === 'merging' && other.stackTopSha === task.stackTopSha && other.wait.length > 0);
  const { wait } = task.wait.length > 0 ? task : (partner ?? task);
  if (wait.length > 0) return waitLines(wait, now);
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
    case 'left':
      return [{ key: 'board.line.left' }];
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
    case 'running': {
      const todo = taskTodo(task, views.sessions ?? []);
      return [todo?.current ? { key: 'todo.line', values: { place: `${todo.current.place}`, total: `${todo.total}`, step: todo.current.text } } : { key: 'board.line.working' }];
    }
    case 'verifying': {
      const running = isChecking(task, views.gateRuns);
      return [running ? { key: 'board.line.checking_now', values: { name: running.gate } } : { key: 'board.line.checking' }];
    }
    case 'merging': {
      const { round, run } = mergingNow(views);
      if (!run || !round.some(({ id }) => id === task.id)) return [{ key: 'board.line.merging' }];
      const others = round.length - 1;
      if (others === 0) return [{ key: 'board.line.merging_now', values: { name: run.gate } }];
      return [{ key: others === 1 ? 'board.line.merging_with_one' : 'board.line.merging_with', values: { name: run.gate, count: String(others) } }];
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
const REPEATS_STATE = ['board.line.working', 'board.line.cancelled', 'board.line.backlog'];

/** The lines for a card, which says the state itself: one that only says it again is left out. */
export const cardLines = (lines: readonly Line[]): Line[] => lines.filter(line => !('key' in line && REPEATS_STATE.includes(line.key)));

