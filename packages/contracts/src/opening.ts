import { z } from 'zod';
import { idSchema } from './common.ts';

/**
 * Editors the app looks for on this computer, in the order they are offered. Another one needs an entry here, one in
 * packages/platform/src/opening.ts for where it is, and its name in apps/web/src/i18n/en/open.ts.
 */
export const editorSchema = z.enum(['vscode', 'cursor', 'windsurf', 'zed']);
export type Editor = z.infer<typeof editorSchema>;

/** What a folder can be opened with. */
export const folderEntrySchema = z.enum(['files', 'terminal', ...editorSchema.options]);
export type FolderEntry = z.infer<typeof folderEntrySchema>;

/** `page`: that of the project at its remote, such as on GitHub, in the browser. */
export const openEntrySchema = z.enum([...folderEntrySchema.options, 'page']);
export type OpenEntry = z.infer<typeof openEntrySchema>;

/** Only names what to open. The daemon looks up the folder or the address itself. */
export const openRequestSchema = z
  .strictObject({
    entry: openEntrySchema,
    /** The folder of this task of the project, instead of the project's own. */
    taskId: idSchema.optional(),
  })
  .refine(({ entry, taskId }) => entry !== 'page' || taskId === undefined, { path: ['entry'], message: 'A task has no page of its own' });

/** `address`: without the sign-in that can stand in it, and without "https://". */
export const remotePageSchema = z.object({ name: z.string(), address: z.string() });

/** no_remote: the repository has none. no_address: it lies where no browser gets to, such as in a folder. */
export const pageProblemSchema = z.enum(['no_remote', 'no_address']);
export type PageProblem = z.infer<typeof pageProblemSchema>;

export const openingSchema = z.object({
  /** False when it is gone, or no longer belongs to the project. */
  hasFolder: z.boolean(),
  /** Those found on this computer. */
  editors: z.array(editorSchema),
  page: remotePageSchema.nullable(),
  /** Why there is no page. Null for a task, which never has one. */
  pageProblem: pageProblemSchema.nullable(),
});
export type OpeningView = z.infer<typeof openingSchema>;
