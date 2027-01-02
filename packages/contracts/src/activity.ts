import { z } from 'zod';
import { msSchema } from './common.ts';

/** What a running turn does besides writing text and using tools, as far as its provider says so. */
export const turnActivitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('thinking') }),
  /** It makes the text of a file, which can take minutes before the tool starts. Null: it hasn't named the file yet. */
  z.object({ kind: z.literal('writing'), file: z.string().nullable() }),
  /** The provider did not answer, and its program tries again. `until`: when, where it says so. */
  z.object({ kind: z.literal('retrying'), why: z.enum(['overloaded', 'limit', 'server', 'network', 'other']), until: msSchema.nullable() }),
  /** It sums the conversation up to make room. */
  z.object({ kind: z.literal('compacting') }),
]);
export type TurnActivity = z.infer<typeof turnActivitySchema>;

/** The end of what a command printed. For the owner alone: no agent gets it from MINION. */
export const MAX_TOOL_OUTPUT_CHARS = 8000;
/** After this it is deleted. The line of the step stays. */
export const KEEP_TOOL_OUTPUT_MS = 14 * 24 * 3_600_000;

export const toolOutputSchema = z.object({
  text: z.string(),
  /** Only its end is here. */
  isCut: z.boolean(),
  /** The command still runs. */
  isLive: z.boolean(),
});
export type ToolOutput = z.infer<typeof toolOutputSchema>;
