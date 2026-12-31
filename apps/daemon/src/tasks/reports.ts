import { OrcError, type Id, type Reader, type SessionRecord, type TaskRecord, type Writer } from '@orc/contracts';
import { newestFirst } from '../lead/history.ts';

export interface FinishedReport {
  taskId: Id;
  title: string;
  text: string;
}

/** Refuses a decision about another report than the one that waits for it. */
export const requireNewest = ({ submission }: Pick<TaskRecord, 'submission'>, reportId: Id): void => {
  if (submission?.turnId !== reportId) throw new OrcError('stale', 'There is a newer report than the one you read. Read it again', { reportId: submission?.turnId });
};

/** The accepted reports that a task directly depends on. Its worker needs them, and has no other way to them. */
export const reportsFor = (read: Reader, { dependsOn }: Pick<TaskRecord, 'dependsOn'>): FinishedReport[] =>
  dependsOn.flatMap(id => {
    const task = read.task(id);
    return task?.state === 'accepted' && task.submission?.report !== undefined ? [{ taskId: id, title: task.title, text: task.submission.report }] : [];
  });

const givenKey = (turnId: Id): string => `reports-given:${turnId}`;

/** Remembers what the prompt of this turn contains, so that the conversation gets no report twice. */
export const markGiven = (w: Writer, sessionId: Id, turnId: Id, reports: readonly FinishedReport[]): void => {
  if (reports.length > 0) w.saveToolCall(sessionId, givenKey(turnId), reports.map(({ taskId }) => taskId));
};

/** The reports that the conversation of this session doesn't contain yet. A task can be made to depend on one after its worker has begun. */
export const reportsToGive = (read: Reader, task: Pick<TaskRecord, 'dependsOn'>, { id, providerRef }: Pick<SessionRecord, 'id' | 'providerRef'>): FinishedReport[] => {
  const reports = reportsFor(read, task);
  if (providerRef === null || reports.length === 0) return reports;
  const given = new Set<Id>();
  // From the newest row back, so what an agent did in a turn comes before the row of the turn.
  let hasActed = false;
  for (const item of newestFirst(read, id)) {
    if (item.kind === 'text' || item.kind === 'tool') hasActed = true;
    if (item.kind !== 'turn') continue;
    // One that failed before its agent began may never have delivered its prompt.
    if (item.state === 'ok' || hasActed) for (const taskId of (read.toolCallResult(id, givenKey(item.turnId))?.result as Id[] | undefined) ?? []) given.add(taskId);
    hasActed = false;
  }
  return reports.filter(({ taskId }) => !given.has(taskId));
};
