import type { GateRunView, Id, Ms, TaskState, TaskView } from '@orc/contracts';
import type { TFunction } from 'i18next';
import type { OverviewData } from './liveViews';
import { ownerNeed } from './ownerNeed';
import { isLeadSession } from './roleChats';
import { waitOf } from './taskLine';
import { taskStatus, type TaskStatus } from './taskStatus';

/** What is being done to a task: by an agent, or by MINION itself. */
export type Movement = 'working' | 'checking' | 'merging';

const MOVEMENTS: Partial<Record<TaskState, Movement>> = { running: 'working', verifying: 'checking', merging: 'merging' };

export type GoingViews = Pick<OverviewData, 'sessions' | 'tasks' | 'holds' | 'approvals' | 'questions' | 'gateRuns'>;

/** Only a review waits for the Manager, and that is no movement. */
const NO_MANAGER = { leadPausedReason: null, leadWait: [] };

/**
 * What is being done to a task right now. Null while it stands still, whatever its state is called:
 * a check can wait for a free place, and a merge for the owner. Every mark that turns comes from here.
 */
export const movementOf = (task: TaskView, views: Omit<GoingViews, 'sessions'>): Movement | null => {
  const movement = MOVEMENTS[task.state];
  if (!movement || ownerNeed(task, views)) return null;
  // Merges of other projects and their pauses are none of its business.
  const tasks = views.tasks.filter(({ projectId }) => projectId === task.projectId);
  const holds = views.holds.filter(({ projectId }) => projectId === task.projectId);
  // Without the numbers of the computer: they come at other times than the task and would make the mark flicker.
  return waitOf(task, { ...views, project: NO_MANAGER, tasks, holds }, null, 0).length === 0 ? movement : null;
};

/**
 * The state that every mark and count shows. A check or a merge that stands still is waiting: counted
 * as going on, it would contradict what is said to be going on.
 */
export const statusOf = (task: TaskView, views: Omit<GoingViews, 'sessions'>): TaskStatus => {
  if (ownerNeed(task, views)) return 'needs_you';
  return MOVEMENTS[task.state] && movementOf(task, views) === null ? 'waiting' : taskStatus(task);
};

/**
 * Since when. For a check and a merge that is the first step that runs, and not the state itself, which can
 * have waited for a free place before. The steps after it change nothing. One that was stopped begins anew.
 */
export const movingSince = ({ id, state, stateSince }: TaskView, gateRuns: readonly GateRunView[]): Ms => {
  if (state === 'running') return stateSince;
  const phase = state === 'merging' ? 'merge' : 'verify';
  const runs = gateRuns.filter(run => run.taskId === id && run.phase === phase && run.startedAt >= stateSince).sort((a, b) => a.startedAt - b.startedAt);
  const stopped = runs.findLastIndex(run => run.status === 'aborted');
  return runs[stopped + 1]?.startedAt ?? stateSince;
};

/** How much goes on, by who does it. */
export interface Going {
  agents: number;
  checks: number;
  merges: number;
  /** Since when the longest of it. Null while nothing does. */
  since: Ms | null;
}

/** All that goes on in a project but for the Manager's own turn: agents with a task or a question, checks and merges. */
export const goingOn = (views: GoingViews, projectId: Id): Going => {
  const moving = views.tasks.flatMap(task => {
    const movement = task.projectId === projectId ? movementOf(task, views) : null;
    return movement ? [{ movement, since: movingSince(task, views.gateRuns) }] : [];
  });
  const talks = talksOf(views, projectId);
  const count = (kind: Movement) => moving.filter(({ movement }) => movement === kind).length;
  const starts = [...moving, ...talks].map(({ since }) => since);
  return { agents: count('working') + talks.length, checks: count('checking'), merges: count('merging'), since: starts.length > 0 ? Math.min(...starts) : null };
};

/** The agents at work without a task: a role that was asked something, or the one that works without the team. */
export const talksOf = ({ sessions }: Pick<GoingViews, 'sessions'>, projectId: Id): { role: string; since: Ms }[] =>
  sessions.flatMap(session =>
    session.projectId === projectId && session.taskId === null && session.endedAt === null && session.runningTurn && !isLeadSession(session, projectId)
      ? [{ role: session.role, since: session.runningTurn.startedAt }]
      : [],
  );

export const isStill = ({ agents, checks, merges }: Going): boolean => agents + checks + merges === 0;

/** "1 agent works, 2 tasks are being checked". Empty while nothing goes on. */
export const goingText = ({ agents, checks, merges }: Going, t: TFunction): string =>
  [
    ...(agents > 0 ? [t('plan.going.agents', { count: agents })] : []),
    ...(checks > 0 ? [t('plan.going.checks', { count: checks })] : []),
    ...(merges > 0 ? [t('plan.going.merges', { count: merges })] : []),
  ].join(', ');

/** The one mark for all of it. Its colour says whose move it is, and an agent's counts first. */
export const goingStatus = ({ agents, checks }: Going): TaskStatus => (agents > 0 ? 'working' : checks > 0 ? 'checking' : 'merging');
