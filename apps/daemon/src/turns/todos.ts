import { isDeepStrictEqual } from 'node:util';
import { clip, oneLine } from '@orc/core';
import { MAX_TODO_STEP_CHARS, MAX_TODO_STEPS, TODO_EVERY_MS, TODO_USAGE_EVERY_MS, type AgentEvent, type Id, type Ms, type SessionRecord, type Store, type TodoList, type TodoStep, type TurnOutcome, type Writer } from '@orc/contracts';
import { emitSession, need } from '../emit.ts';
import { redact } from '../redact.ts';

export interface TurnTodo {
  heard(list: Extract<AgentEvent, { type: 'todo' }>): void;
  /** Inside the transaction that ends the turn. Stores what is still waiting, or takes away a list that is over. */
  close(w: Writer, outcome: TurnOutcome, at: Ms): void;
}

export interface TurnTodoParts {
  store: Store;
  clock: () => Ms;
  turnId: Id;
  session: Pick<SessionRecord, 'id' | 'taskId'>;
  onError: (error: unknown) => void;
  /** For tests. */
  everyMs?: { steps: Ms; usage: Ms };
}

/** Secrets go first: a text that was shortened before could keep half of one. */
const tidy = (steps: readonly TodoStep[]): TodoStep[] =>
  steps
    .slice(0, MAX_TODO_STEPS)
    .map(({ text, state }) => ({ text: clip(oneLine(redact(text)), MAX_TODO_STEP_CHARS), state }))
    .filter(({ text }) => text !== '');

/**
 * Keeps the agent's own list with its session. An agent can write it many times in a moment, and each change that is
 * stored goes to every page. So the first one counts at once, and then only the latest after a pause.
 */
export const openTurnTodo = ({ store, clock, turnId, session, onError, everyMs = { steps: TODO_EVERY_MS, usage: TODO_USAGE_EVERY_MS } }: TurnTodoParts): TurnTodo => {
  /** Undefined until this turn has reported one. Null: it has emptied it. */
  let latest: TodoList | null | undefined;
  let stored: TodoList | null = null;
  let storedAt = -Infinity;
  let waiting: { timer: NodeJS.Timeout; due: number } | null = null;

  const save = (w: Writer, todo: TodoList | null, at: Ms): void => {
    if (isDeepStrictEqual(need(w.session(session.id), 'session').todo, todo)) return;
    w.updateSession(session.id, { todo });
    emitSession(w, session.id, at);
  };
  const stopWaiting = (): void => {
    if (waiting) clearTimeout(waiting.timer);
    waiting = null;
  };
  const write = (): void => {
    stopWaiting();
    if (latest === undefined) return;
    const todo = latest;
    store.tx(w => save(w, todo, clock()));
    stored = todo;
    storedAt = performance.now();
  };

  return {
    heard: ({ steps, usage }) => {
      const known = tidy(steps);
      latest = known.length === 0 ? null : { turnId, steps: known, ...(usage && { usage }) };
      if (isDeepStrictEqual(latest, stored) && storedAt > 0) return stopWaiting();
      const now = performance.now();
      const due = storedAt + (isDeepStrictEqual(latest?.steps, stored?.steps) ? everyMs.usage : everyMs.steps);
      if (due <= now) return write();
      if (waiting && waiting.due <= due) return;
      stopWaiting();
      const late = () => {
        try {
          write();
        } catch (error) {
          onError(error);
        }
      };
      waiting = { timer: setTimeout(late, due - now), due };
    },
    close: (w, outcome, at) => {
      stopWaiting();
      const todo = latest === undefined ? need(w.session(session.id), 'session').todo : latest;
      const isHandedIn = session.taskId !== null && w.task(session.taskId)?.submission?.turnId === turnId;
      // A turn of a conversation that ended well without a word about the list has answered something else.
      const isOld = session.taskId === null && latest === undefined;
      const isOver = isHandedIn || (outcome === 'ok' && (isOld || todo?.steps.every(({ state }) => state === 'done')));
      save(w, isOver ? null : todo, at);
    },
  };
};
