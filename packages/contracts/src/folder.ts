import { z } from 'zod';
import { idSchema, shaSchema } from './common.ts';

/** Longer files are cut, at the end of a line, and can't be changed in the page. */
export const MAX_SHOWN_FILE_CHARS = 200_000;
/** Of a whole project. Far more than most have, and the page still builds its tree from them at once. */
export const MAX_SHOWN_PATHS = 100_000;
/** Lines that a search in files shows, in all and of one file. Nobody reads on beyond that. */
export const MAX_FOUND_LINES = 500;
export const MAX_FOUND_LINES_PER_FILE = 20;
/** Places of one name. More would not help anybody to choose. */
export const MAX_SYMBOL_PLACES = 20;

/**
 * All files of a project, or of the work of a task. Only what Git records or would record, so nothing that it ignores.
 * folder: the project's own folder as it is now, which only the PC gets to see. branch: the base branch. task: the
 * folder of the task, or its last commit when that is gone.
 */
export const fileTreeSchema = z.object({
  /** What was read: a commit, or the content of a folder with what isn't committed yet. */
  sha: shaSchema,
  source: z.enum(['folder', 'branch', 'task']),
  /** From the top, with "/". At most `MAX_SHOWN_PATHS`. */
  paths: z.array(z.string()),
  /** Those of them that are new or different: in a folder since its last commit, in a task since it began. */
  changed: z.array(z.string()),
  isCut: z.boolean(),
  /** For who asks, now: files can be made and renamed here. Whether the text of one can be changed is said with that file. */
  canChange: z.boolean(),
});
export type FileTree = z.infer<typeof fileTreeSchema>;

/**
 * Why a file that is shown can't be changed here. device: only the PC can. place: it is no longer in a folder on this
 * computer, or another computer decides about it. review: what is being checked or merged is a commit, and would lack the change.
 * secret: a part of it is hidden, and would be lost. encoding: writing it back would change more than what was typed.
 */
export const readOnlySchema = z.enum(['device', 'place', 'review', 'secret', 'encoding', 'cut']);
export type ReadOnlyReason = z.infer<typeof readOnlySchema>;

/** Of the bytes of a file. */
const fileHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const shownFileSchema = z.object({
  sha: shaSchema,
  text: z.string(),
  isCut: z.boolean(),
  /** Why there is no text. A file that usually holds secrets is never read. */
  hidden: z.enum(['secret', 'binary', 'link']).nullable(),
  /** For `saveFile`. Null when it can't be changed here. */
  hash: fileHashSchema.nullable(),
  readOnly: readOnlySchema.nullable(),
});
export type ShownFile = z.infer<typeof shownFileSchema>;

/**
 * `hash`: that of the file the owner has seen, either the one they opened or the one that a `stale` told them about.
 * `text`: with line breaks of any kind. The file keeps its own, and its byte order mark.
 */
export const saveFileSchema = z.strictObject({ path: z.string().min(1).max(1_000), text: z.string().max(MAX_SHOWN_FILE_CHARS), hash: fileHashSchema });

/** The details of a `stale` that `saveFile` answers: what the file is now. */
export const savedFileSchema = z.object({ hash: fileHashSchema });
export type SavedFile = z.infer<typeof savedFileSchema>;

/** Of a file or folder, from the top, with "/". */
const pathSchema = z.string().min(1).max(1_000);
/** An empty file. Folders on the way that aren't there yet are made too. */
export const makeFileSchema = z.strictObject({ path: pathSchema });
/** Another name in the same folder. */
export const renameFileSchema = z.strictObject({ path: pathSchema, name: z.string().min(1).max(255) });
/** What was made or renamed, as it is called now, and all files with it. */
export const changedTreeSchema = z.object({ path: z.string(), tree: fileTreeSchema });
export type ChangedTree = z.infer<typeof changedTreeSchema>;

/** Exactly this text, within one line. `reader`: one place to search from. Its next search ends the one before with `expired`. */
export const fileSearchSchema = z.object({
  text: z.string().min(1).max(200).regex(/^[^\r\n\0]*$/, 'Only one line'),
  matchCase: z.boolean(),
  reader: idSchema,
});

export const foundInFilesSchema = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      /** With what is around the first hit of each line. Long lines are cut on both sides. */
      lines: z.array(z.object({ line: z.number().int(), before: z.string(), match: z.string(), after: z.string() })),
      /** Lines of this file that are left out. */
      more: z.number().int(),
    }),
  ),
  /** Why there can be more files than these. */
  cut: z.enum(['number', 'time']).nullable(),
  /** Files that were too large to look into. */
  large: z.number().int(),
});
export type FoundInFiles = z.infer<typeof foundInFilesSchema>;

/** Where the index has something of a name. Its lines are those of the base branch. */
export const symbolPlaceSchema = z.object({ path: z.string(), line: z.number().int(), kind: z.string(), container: z.string().nullable() });
export type SymbolPlace = z.infer<typeof symbolPlaceSchema>;
