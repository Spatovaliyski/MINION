import { MAX_TODO_RAW_CHARS, MAX_TODO_STEPS, type TodoState, type TodoStep } from '@orc/contracts';
import { list, record, text, type Json } from './protocol.ts';

/** How Codex reports each call of its tool `update_plan`, which always writes the whole list. */
export const PLAN_UPDATED = 'turn/plan/updated';

const STATES: Record<string, TodoState> = { completed: 'done', inProgress: 'doing', pending: 'open' };

/** Null when it isn't in a form that we know. */
export const readPlan = ({ plan }: Json): TodoStep[] | null =>
  Array.isArray(plan)
    ? list(plan).slice(0, MAX_TODO_STEPS).flatMap(item => {
        const { step, status } = record(item);
        const [words, state] = [text(step), STATES[text(status) ?? '']];
        return words !== null && state ? [{ text: words.slice(0, MAX_TODO_RAW_CHARS), state }] : [];
      })
    : null;
