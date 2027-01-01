import { MAX_TODO_RAW_CHARS, MAX_TODO_STEPS, type TodoState, type TodoStep } from '@orc/contracts';

/**
 * Claude Code's tool for a to-do list. Each call has the whole list, and it changes nothing but that. Newer versions offer
 * four others in its place (TaskCreate and so on), with a description nine times as long and a call for each step:
 * `CLAUDE_CODE_ENABLE_TASKS` in env.ts keeps this one.
 */
export const TODO_TOOL = 'TodoWrite';

const STATES: Record<string, TodoState> = { completed: 'done', in_progress: 'doing', pending: 'open' };

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** The list as Claude Code has stored it, from the result of a call. Null when it isn't there or not in this form. */
export const readTodos = (output: unknown, redact: (text: string) => string): TodoStep[] | null => {
  const { newTodos } = record(output);
  if (!Array.isArray(newTodos)) return null;
  return newTodos.slice(0, MAX_TODO_STEPS).flatMap(todo => {
    const { content, status } = record(todo);
    const state = typeof status === 'string' ? STATES[status] : undefined;
    return typeof content === 'string' && state ? [{ text: redact(content).slice(0, MAX_TODO_RAW_CHARS), state }] : [];
  });
};
