import { namesGitFolder, type CommandShell, type RememberedCommand } from '@orc/contracts';
import { mayNameGitFolder } from './git-folder.ts';

const MAX_LENGTH = 4000;
/**
 * What the owner can't see or would take for something else: control characters except newline and
 * tab, characters that change the direction or have no width, half characters, every space or line
 * break that isn't the usual one, and signs that are drawn as nothing.
 */
const UNSEEN = /[^\P{C}\n\t]|[^\P{Z} ]|\p{Default_Ignorable_Code_Point}|[\u2800\ufffc\u{13441}\u{13442}\u{16fe4}\u{1d159}]/u;
/** More than two empty lines or 40 spaces in a row, which could push the rest of a command out of sight. */
const GAP = /\n(?:[ \t]*\n){3}|[ \t]{41}/;

const WORDS = /[\p{L}\p{M}\p{N}_]+/gu;
/** Many Cyrillic and Greek letters look like Latin ones, so a word of both can pass for another. */
const mixesAlphabets = (text: string): boolean =>
  (text.match(WORDS) ?? []).some(word => /\p{Script=Latin}/u.test(word) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word));

/** `shell` as the provider gave it, `folder` null when it isn't inside the working folder of the task. */
export interface AskedCommand {
  shell: CommandShell | undefined;
  folder: string | null;
  command: string;
}

/** What a rule for this command has to be, or null for one that always asks. */
export const rememberable = ({ shell, folder, command }: AskedCommand, holdsSecret: (text: string) => boolean): RememberedCommand | null => {
  if (shell === undefined || folder === null || command.trim() === '' || command.length > MAX_LENGTH) return null;
  if (GAP.test(command) || mayNameGitFolder(command)) return null;
  if ([command, folder].some(text => UNSEEN.test(text) || mixesAlphabets(text) || namesGitFolder(text) || holdsSecret(text))) return null;
  return { shell, folder, command };
};
