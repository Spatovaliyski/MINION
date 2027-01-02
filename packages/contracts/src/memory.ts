import { z } from 'zod';
import { idSchema, msSchema, textSchema } from './common.ts';

/** Long enough for a decision and its reason, short enough that many fit into one session. */
export const NOTE_MAX_CHARS = 2000;
/** Per project, and for the notes that count everywhere. Beyond it, agents must replace a note. */
export const MAX_NOTES = 500;

/** By agents, per project, those that count. One more, and the one that is missed least retires. */
export const MAX_AGENT_NOTES = 80;
/** What one agent writes, every later session may read. */
export const AGENT_NOTE_MAX_CHARS = 400;
const DAY_MS = 24 * 3_600_000;
/** An agent's note that no session was given for this long retires. */
export const NOTE_UNUSED_MS = 45 * DAY_MS;
/** For this long the owner can bring a retired one back. */
export const NOTE_RETIRED_MS = 90 * DAY_MS;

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
    /** The files it names, as it names them. */
    files: z.array(z.string()),
    /** One of its files has changed since, so it may be wrong by now. */
    isOutdated: z.boolean(),
    /** When a session was last given it, to the day. */
    usedAt: msSchema,
    /** No agent sees it any more. Only an agent's own notes retire, never the owner's or a pinned one. */
    retiredAt: msSchema.nullable(),
  })
  .refine(note => note.approved || (note.author.by === 'agent' && (note.projectId === null || note.author.machineId !== undefined)), {
    message: 'Only a proposal for all projects, or a note from a helper, waits for approval',
  });
export type Note = z.infer<typeof noteSchema>;
