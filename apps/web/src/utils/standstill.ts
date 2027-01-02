import type { Id, Ms, ProjectView, WaitCode } from '@orc/contracts';
import { attentionList } from './attention';
import { goingOn, isStill } from './going';
import type { OverviewData } from './liveViews';
import { decidesHere } from './machines';
import { isOver } from './taskStatus';

/** After this long without any movement the owner is told that a project stands still. */
export const STANDSTILL_MS = 15 * 60_000;

/** you: something only the owner can move on. limit: a usage limit. space: memory or disk. paused: the Manager. other: what the tasks say. */
export type StandstillCause = 'you' | 'limit' | 'space' | 'paused' | 'other';
export interface Standstill {
  projectId: Id;
  /** The last time anything moved. */
  since: Ms;
  cause: StandstillCause;
}

const LIMITS: ReadonlySet<WaitCode> = new Set(['quota', 'limit', 'budget']);

/** The cause that stops the most. What waits for the owner comes first, as only they can do something about it. */
const causeOf = (overview: OverviewData, { id, leadPausedReason, leadWait }: ProjectView): StandstillCause => {
  if (leadPausedReason !== null) return 'paused';
  if (attentionList(overview, null).some(({ projectId }) => projectId === id)) return 'you';
  const waits = [...leadWait, ...overview.tasks.filter(({ projectId }) => projectId === id).flatMap(({ wait }) => wait)];
  if (waits.some(({ code }) => LIMITS.has(code))) return 'limit';
  return waits.some(({ code }) => code === 'resources') ? 'space' : 'other';
};

/**
 * Projects with open work in which nothing has moved for a while, whatever the reason. Not those that the owner has paused or is
 * testing: that is their own doing. A command that is asked about belongs to a running turn, so such a turn doesn't count as movement.
 */
export const standstills = (overview: OverviewData, now: Ms): Standstill[] =>
  overview.projects.flatMap(project => {
    const { id } = project;
    if (!decidesHere(project)) return [];
    const tasks = overview.tasks.filter(task => task.projectId === id && !isOver(task));
    if (tasks.length === 0) return [];
    if (overview.holds.some(hold => hold.projectId === id && hold.taskId === null && hold.createdBy === 'owner')) return [];
    const asked = overview.approvals.filter(({ projectId }) => projectId === id);
    const waitingTurns = new Set(asked.map(({ turnId }) => turnId));
    const sessions = overview.sessions.filter(session => session.projectId === id);
    if (sessions.some(({ runningTurn }) => runningTurn !== null && !waitingTurns.has(runningTurn.id))) return [];
    if (!isStill(goingOn({ ...overview, sessions: sessions.map(session => ({ ...session, runningTurn: null })) }, id))) return [];
    const since = Math.max(
      ...tasks.map(({ stateSince, updatedAt }) => Math.max(stateSince, updatedAt)),
      ...asked.map(({ createdAt }) => createdAt),
      ...overview.questions.filter(({ projectId }) => projectId === id).map(({ createdAt }) => createdAt),
    );
    return now - since < STANDSTILL_MS ? [] : [{ projectId: id, since, cause: causeOf(overview, project) }];
  });
