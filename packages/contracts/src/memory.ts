import { z } from 'zod';
import { idSchema, msSchema, textSchema } from './common.ts';

/** Long enough for a decision and its reason, short enough that many fit into one session. */
export const NOTE_MAX_CHARS = 2000;
/** Per project, and for the notes that count everywhere. Beyond it, agents must replace a note. */
export const MAX_NOTES = 500;

export const noteTextSchema = textSchema(NOTE_MAX_CHARS);

/**
 * What the team remembers. Given to agents as information, never as rules or permission.
 * `author`, `taskId` and the times come from the daemon, never from an agent's argument.
 */
export const noteSchema = z
  .object({
    id: idSchema,
    /** Null: for all projects, which is how the owner likes things done. */
    projectId: idSchema.nullable(),
    text: z.string(),
    author: z.discriminatedUnion('by', [
      z.object({ by: z.literal('owner') }),
      /** The role's title when it was written, so a later rename or removal doesn't change history. */
      z.object({ by: z.literal('agent'), role: z.string(), projectId: idSchema, taskId: idSchema.nullable(), /** It worked on that helper. Left out: here. */ machineId: idSchema.optional() }),
    ]),
    pinned: z.boolean(),
    /** False only for an agent's proposal for all projects, and for what an agent on a helper noted. No agent sees it before the owner approves. */
    approved: z.boolean(),
    createdAt: msSchema,
    updatedAt: msSchema,
  })
  .refine(note => note.approved || (note.author.by === 'agent' && (note.projectId === null || note.author.machineId !== undefined)), {
    message: 'Only a proposal for all projects, or a note from a helper, waits for approval',
  });
export type Note = z.infer<typeof noteSchema>;
