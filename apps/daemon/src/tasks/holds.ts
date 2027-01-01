import { OrcError, type HoldRecord, type Id, type Ms, type NewHold, type Reader, type TaskRecord, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need, needMainProject, startsHere } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { isOver } from './steps.ts';

const MINUTE = 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

export const openHold = (w: Writer, hold: NewHold): void => {
  w.createHold(hold);
  const { projectId, createdAt: at } = hold;
  w.emit({ type: 'hold.created', payload: { hold }, projectId, at });
};

/** False when it was already released. */
export const releaseHold = (w: Writer, id: Id, by: 'owner' | 'system' | 'expiry', at: Ms): boolean => {
  const { projectId } = need(w.hold(id), 'hold');
  if (!w.releaseHold(id, at)) return false;
  w.emit({ type: 'hold.released', payload: { holdId: id, by }, projectId, at });
  return true;
};

/** What keeps the check or merge of this task. A question about it waits for the merge: a check changes nothing. */
export const holdsOn = (read: Reader, { id, state }: Pick<TaskRecord, 'id' | 'state'>, now: Ms): HoldRecord[] =>
  read.activeHolds({ taskId: id }, now).filter(({ kind }) => state === 'merging' || kind === 'owner_paused' || kind === 'owner_testing');

export interface Holds {
  handlers: Handlers;
  /** Ends the ones that run out from now on, and those that did while the app was closed. */
  start(): void;
  stop(): void;
}

export const createHolds = ({ store, clock, newId }: Core): Holds => {
  let timer: NodeJS.Timeout | undefined;
  let on = false;
  let unsubscribe = () => {};

  const expire = (): void => {
    clearTimeout(timer);
    if (!on) return;
    const now = clock();
    const over = store.read.expiredHolds(now).filter(({ projectId }) => startsHere(store.read, projectId));
    if (over.length > 0) store.tx(w => over.forEach(hold => releaseHold(w, hold.id, 'expiry', now)));
    const next = store.read.activeHolds({}, now).reduce((first, hold) => Math.min(first, hold.expiresAt ?? Infinity), Infinity);
    if (next === Infinity) return;
    timer = setTimeout(expire, Math.min(Math.max(next - now, 0) + 1, MAX_TIMER_MS));
    timer.unref();
  };

  return {
    start: () => {
      on = true;
      expire();
      unsubscribe = store.subscribe(events => {
        // Not at once: this runs inside the call that created the hold. A project may also have come back to this computer.
        if (events.some(event => event.type === 'hold.created' || event.type === 'project.updated')) setImmediate(expire);
      });
    },
    stop: () => {
      on = false;
      unsubscribe();
      clearTimeout(timer);
    },
    handlers: {
      createHold: ({ body: { kind, projectId, taskId = null, reason = '', minutes } }) => {
        needMainProject(store.read, projectId);
        if (taskId !== null) {
          const task = need(store.read.task(taskId), 'task');
          if (task.projectId !== projectId) throw new OrcError('not_found', 'This project has no such task');
          if (isOver(task)) throw new OrcError('conflict', 'This task is already over');
        }
        const at = clock();
        const id = newId();
        const expiresAt = minutes === undefined ? null : at + minutes * MINUTE;
        store.tx(w => openHold(w, { id, projectId, taskId, questionId: null, kind, createdBy: 'owner', reason, expiresAt, createdAt: at }));
        const { releasedAt: _, ...view } = need(store.read.hold(id), 'hold');
        return view;
      },
      releaseHold: ({ params: { id } }) => {
        needMainProject(store.read, need(store.read.hold(id), 'hold').projectId);
        store.tx(w => void releaseHold(w, id, 'owner', clock()));
        return { ok: true };
      },
    },
  };
};
