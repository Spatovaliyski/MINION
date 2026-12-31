import { z } from 'zod';
import { idSchema, msSchema } from './common.ts';

/** Which program reads the text: the same line can mean something else in another one. `codex` runs it outside its sandbox. */
export const commandShellSchema = z.enum(['bash', 'powershell', 'codex']);
export type CommandShell = z.infer<typeof commandShellSchema>;

/**
 * A command the owner always allows in one project. Only the very same text counts, in the same
 * shell and the same folder. What it runs can still change, for example a script in the repository.
 */
export const commandRuleSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  shell: commandShellSchema,
  /** Within the working folder of the task, with `/`. Empty for that folder itself. */
  folder: z.string(),
  command: z.string(),
  createdAt: msSchema,
});
export type CommandRule = z.infer<typeof commandRuleSchema>;
/** What has to be the same. */
export type RememberedCommand = Pick<CommandRule, 'shell' | 'folder' | 'command'>;

/** Straight after an option there is no space before the name, as in `-C.git`. PowerShell also takes longer dashes. */
const GIT_FOLDER = /(^|[^\w-])([-\u2013-\u2015][\w-]*)?\.git(?![\w-])|git~\d/i;
/** At the end of a line, Bash, PowerShell and cmd each take one of these for "goes on in the next line". */
const LINE_GOES_ON = /[\\`^]\r?\n/g;
/** PowerShell reads typographic quotes like the plain ones. */
const QUOTES = /["'`^\u2018-\u201e]/g;

/**
 * Whether a command names the .git folder, also with quotes, escapes or a line break inside the
 * name and by its Windows short name. Such a command always asks: a hook or setting there runs
 * later, unseen.
 */
export const namesGitFolder = (command: string): boolean =>
  [command, command.replace(LINE_GOES_ON, '')]
    .flatMap(text => [text, text.replace(QUOTES, ''), text.replace(QUOTES, '').replaceAll('\\', '')])
    .some(text => GIT_FOLDER.test(text));
