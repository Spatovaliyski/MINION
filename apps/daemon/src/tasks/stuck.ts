import { MAX_LEAD_FREES, type Id, type Ms, type Reader, type TaskRecord, type TurnRecord, type Writer } from '@orc/contracts';
import type { TurnEnd } from '../turns/runner.ts';
import { stoppedMessage } from '../merging/texts.ts';
import { isOwnersTask, tellLead } from './steps.ts';

const freedKey = (taskId: Id, nth: number): string => `freed:${taskId}:${nth}`;

/** The key for the message that sends a stopped task back to its worker, with how often the Manager can do that after it. Null when it is up to the owner. */
export const nextFree = (read: Reader, taskId: Id): { key: string; left: number } | null => {
  for (let nth = 1; nth <= MAX_LEAD_FREES; nth += 1) {
    if (read.messageByKey(freedKey(taskId, nth)) === null) return { key: freedKey(taskId, nth), left: MAX_LEAD_FREES - nth };
  }
  return null;
};

/** How a turn of a worker ended, as its task keeps it. */
export const endKey = (turnId: Id): string => `turn:${turnId}:end`;
export type StoredEnd = Pick<TurnEnd, 'stoppedBy' | 'retryAfterMs'>;
export const endOf = (read: Reader, { id, sessionId }: Pick<TurnRecord, 'id' | 'sessionId'>): StoredEnd => (read.toolCallResult(sessionId, endKey(id))?.result as StoredEnd | undefined) ?? { stoppedBy: null, retryAfterMs: null };
/** Of its last turn: whether its agent tried too many dangerous commands. */
export const wasStoppedForDanger = (read: Reader, taskId: Id): boolean => {
  const turns = (read.taskDetail(taskId)?.sessions ?? []).flatMap(({ id }) => read.lastTurn(id) ?? []);
  const last = turns.toSorted((a, b) => a.startedAt - b.startedAt).at(-1);
  return last !== undefined && endOf(read, last).stoppedBy === 'danger';
};

/**
 * A task stopped and waits for the owner. The owner may be away, so the Manager can have it go on, a few times. `isForWorker`: a worker
 * could do something about it. Without that the Manager would only pay for reading what it can't change.
 */
export const tellStopped = (w: Writer, newId: () => Id, { key, task, reason, isForWorker = true }: { key: string; task: TaskRecord; reason: string; isForWorker?: boolean }, at: Ms): void => {
  const who = isOwnersTask(w, task) ? 'owner' : !isForWorker || nextFree(w, task.id) === null ? 'told' : 'lead';
  tellLead(w, newId, { key, task, body: stoppedMessage(task, reason, who), badge: 'failed', wakes: who === 'lead' }, at);
};
