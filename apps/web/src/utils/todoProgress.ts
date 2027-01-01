import type { SessionView, TaskView, TodoState, TokenUse } from '@orc/contracts';
import type { TFunction } from 'i18next';

/** `stopped`: the agent was at it when its turn ended, and nobody is now. */
export type ShownState = TodoState | 'stopped';

export interface TodoProgress {
  steps: { text: string; state: ShownState }[];
  done: number;
  total: number;
  /** The step that goes on, counted from 1. Null while the agent names none, or doesn't work. */
  current: { place: number; text: string } | null;
  /** Of the turn that runs, as far as its provider has said. */
  usage: TokenUse | null;
}

/**
 * How far an agent is by its own to-do list. Null without one, and for a list that says nothing about what the agent does now.
 * The next turn of a task goes on with the same work, so the list still holds. In a conversation it may be about anything.
 */
export const todoProgress = (session: Pick<SessionView, 'taskId' | 'runningTurn' | 'endedAt' | 'todo'> | null | undefined): TodoProgress | null => {
  if (!session?.todo || session.endedAt !== null) return null;
  const { todo, runningTurn, taskId } = session;
  const isOfThisTurn = runningTurn?.id === todo.turnId;
  if (runningTurn && !isOfThisTurn && taskId === null) return null;
  const steps = todo.steps.map(({ text, state }) => ({ text, state: state === 'doing' && !runningTurn ? ('stopped' as const) : state }));
  const index = steps.findIndex(({ state }) => state === 'doing');
  return {
    steps,
    done: steps.filter(({ state }) => state === 'done').length,
    total: steps.length,
    current: index < 0 ? null : { place: index + 1, text: steps[index]!.text },
    usage: (isOfThisTurn && todo.usage) || null,
  };
};

/** The same for a task while an agent works on it. Null for one that waits, is checked or is over. */
export const taskTodo = (task: Pick<TaskView, 'sessionId'>, sessions: readonly SessionView[]): TodoProgress | null => {
  const session = sessions.find(({ id }) => id === task.sessionId);
  return session?.runningTurn ? todoProgress(session) : null;
};

/** "3 of 5 · Write the tests", or how many are done while the agent names no step. */
export const todoLine = ({ current, done, total }: TodoProgress, t: TFunction): string =>
  current ? t('todo.line', { place: current.place, total, step: current.text }) : t('todo.done', { done, total });
