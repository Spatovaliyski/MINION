import { z } from 'zod';
import { idSchema, tokenUseSchema } from './common.ts';

/** More than anybody reads, and an agent could write any number. What is beyond is left out. */
export const MAX_TODO_STEPS = 50;
export const MAX_TODO_STEP_CHARS = 200;
/** Of a step on its way from an adapter. It is shortened only after secrets were removed, or half of one could stay. */
export const MAX_TODO_RAW_CHARS = 10_000;
/** An agent can write its list again and again. Each change is a row in the event log, and a page redraws for it. */
export const TODO_EVERY_MS = 1000;
/** When only the tokens have changed. */
export const TODO_USAGE_EVERY_MS = 5000;

/** `doing`: the agent said that it is at it. That holds only while its turn runs. */
export const todoStateSchema = z.enum(['done', 'doing', 'open']);
export type TodoState = z.infer<typeof todoStateSchema>;

export const todoStepSchema = z.object({ text: z.string(), state: todoStateSchema });
export type TodoStep = z.infer<typeof todoStepSchema>;

/** An agent's own plan for its work, as it last reported it. Never worked out from anything else. */
export const todoListSchema = z.object({
  /** The turn that reported it. */
  turnId: idSchema,
  steps: z.array(todoStepSchema).min(1),
  /** What that turn had used by then. Left out when its provider doesn't say it while a turn runs. */
  usage: tokenUseSchema.optional(),
});
export type TodoList = z.infer<typeof todoListSchema>;
