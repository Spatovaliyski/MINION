import { isDeepStrictEqual } from 'node:util';
import { clip, oneLine } from '@orc/core';
import { MAX_TODO_STEP_CHARS, MAX_TODO_STEPS, TODO_EVERY_MS, TODO_USAGE_EVERY_MS, type AgentEvent, type Id, type Ms, type SessionRecord, type Store, type TodoList, type TodoStep, type TurnOutcome, type Writer } from '@orc/contracts';
import { emitSession, need } from '../emit.ts';
import { redact } from '../redact.ts';

type Report = Extract<AgentEvent, { type: 'todo' }>;

export interface TurnTodo {
  heard(list: Report): void;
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
  everyMs?: PaceParts['everyMs'];
}

interface PaceParts {
  /** Passes a list on, without secrets and cut to its limits. */
  write(list: Report): void;
  onError: (error: unknown) => void;
  everyMs?: { steps: Ms; usage: Ms };
  /** Once this much was passed on, only `close` tells of a later list. */
  budget?: { lists: number; bytes: number };
}

export interface TodoPace {
  heard(list: Report): void;
  /** Passes nothing on any more. Returns the last list, if there was one, and whether it still has to be passed on. */
  close(): { list: Report | undefined; isWaiting: boolean };
}

/** As both computers count it. */
export const todoBytes = (steps: readonly TodoStep[]): number => JSON.stringify(steps).length;

/** Secrets go first: a text that was shortened before could keep half of one. */
const tidy = (steps: readonly TodoStep[]): TodoStep[] =>
  steps
    .slice(0, MAX_TODO_STEPS)
    .map(({ text, state }) => ({ text: clip(oneLine(redact(text)), MAX_TODO_STEP_CHARS), state }))
    .filter(({ text }) => text !== '');

/** An agent can write its list many times in a moment. So the first one counts at once, and then only the latest after a pause. */
export const paceTodo = ({ write: pass, onError, everyMs = { steps: TODO_EVERY_MS, usage: TODO_USAGE_EVERY_MS }, budget = { lists: Infinity, bytes: Infinity } }: PaceParts): TodoPace => {
  let latest: Report | undefined;
  let written: Report | undefined;
  let writtenAt = -Infinity;
  let waiting: { timer: NodeJS.Timeout; due: number } | null = null;
  const spent = { lists: 0, bytes: 0 };

  const stopWaiting = (): void => {
    if (waiting) clearTimeout(waiting.timer);
    waiting = null;
  };
  const write = (): void => {
    stopWaiting();
    if (latest === undefined) return;
    const list = latest;
    pass(list);
    written = list;
    writtenAt = performance.now();
    spent.lists += 1;
    spent.bytes += todoBytes(list.steps);
  };
  const isWritten = (): boolean => isDeepStrictEqual(latest, written);

  return {
    heard: ({ steps, usage }) => {
      latest = { type: 'todo', steps: tidy(steps), ...(usage && { usage }) };
      if (isWritten()) return stopWaiting();
      if (spent.lists >= budget.lists || spent.bytes >= budget.bytes) return;
      const now = performance.now();
      const due = writtenAt + (isDeepStrictEqual(latest.steps, written?.steps) ? everyMs.usage : everyMs.steps);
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
    close: () => {
      stopWaiting();
      return { list: latest, isWaiting: !isWritten() };
    },
  };
};

/** Keeps the agent's own list with its session. Each change that is stored goes to every page. */
export const openTurnTodo = ({ store, clock, turnId, session, onError, everyMs }: TurnTodoParts): TurnTodo => {
  const save = (w: Writer, todo: TodoList | null, at: Ms): void => {
    if (isDeepStrictEqual(need(w.session(session.id), 'session').todo, todo)) return;
    w.updateSession(session.id, { todo });
    emitSession(w, session.id, at);
  };
  /** Null: the agent has emptied it. */
  const listOf = ({ steps, usage }: Report): TodoList | null => (steps.length === 0 ? null : { turnId, steps, ...(usage && { usage }) });
  const pace = paceTodo({ write: list => store.tx(w => save(w, listOf(list), clock())), onError, ...(everyMs && { everyMs }) });

  return {
    heard: pace.heard,
    close: (w, outcome, at) => {
      const { list } = pace.close();
      const todo = list === undefined ? need(w.session(session.id), 'session').todo : listOf(list);
      const isHandedIn = session.taskId !== null && w.task(session.taskId)?.submission?.turnId === turnId;
      // A turn of a conversation that ended well without a word about the list has answered something else.
      const isOld = session.taskId === null && list === undefined;
      const isOver = isHandedIn || (outcome === 'ok' && (isOld || todo?.steps.every(({ state }) => state === 'done')));
      save(w, isOver ? null : todo, at);
    },
  };
};
