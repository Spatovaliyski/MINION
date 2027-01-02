import { z } from 'zod';
import { idSchema } from './common.ts';

/**
 * Terminals of the owner, beside a chat. Every route of them is `local`: a shell can do anything on the PC,
 * so a phone or another paired computer never gets one. Agents have none of this.
 */

/** Of the whole PC. */
export const MAX_TERMINALS = 8;
/** What is kept of the output, to show it again after a reload. */
export const TERMINAL_KEPT_CHARS = 200_000;
/** What may wait for a page that reads slowly. Then the program waits too. */
export const TERMINAL_MAX_WAITING_BYTES = 1024 * 1024;

const columns = z.number().int().min(2).max(500);
const rows = z.number().int().min(1).max(300);

export const terminalViewSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  /** The task in whose folder it was opened. Null for the folder of the project. */
  taskId: idSchema.nullable(),
  /** The shell, such as "PowerShell" or "zsh". */
  shell: z.string(),
  /** Null while it runs. It is listed until it is closed. */
  exitCode: z.number().int().nullable(),
});
export type TerminalView = z.infer<typeof terminalViewSchema>;

/** `taskId`: in the folder of that task, `not_found` when it has none. */
export const openTerminalSchema = z.strictObject({ taskId: idSchema.optional(), columns, rows });
export type OpenTerminal = z.infer<typeof openTerminalSchema>;

/** A socket on the PC only. It begins with a `start`, and closes after an `exit`. */
export const TERMINAL_PATH = '/api/terminals/:id/socket';
export const terminalSocketPath = (id: string): string => TERMINAL_PATH.replace(':id', encodeURIComponent(id));

/** One frame is at most 1,024 bytes, so a long text comes in several of them. */
export const terminalInputSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('input'), data: z.string().min(1) }),
  z.strictObject({ t: z.literal('size'), columns, rows }),
]);
export type TerminalInput = z.infer<typeof terminalInputSchema>;

export type TerminalOutput =
  /** `data`: the last of what it has printed so far. */
  | { t: 'start'; terminal: TerminalView; data: string }
  | { t: 'output'; data: string }
  | { t: 'exit'; exitCode: number };
