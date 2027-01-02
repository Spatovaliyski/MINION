import { z } from 'zod';
import type { CommandShell } from './commands.ts';

/** What only the owner may allow, or nobody in a task (`isNeverNeeded`). */
const certain = ['outside', 'own_folder', 'system', 'branch', 'push', 'force_push', 'release', 'history', 'machine', 'rights', 'process', 'download', 'encoded'] as const;
/** What can be fine and can be not, or where the text doesn't say what the command would hit. */
const unclear = ['unknown_target', 'everything', 'unknown_process', 'unread', 'git_folder'] as const;

export const dangerWhySchema = z.enum([...certain, ...unclear]);
export type DangerWhy = z.infer<typeof dangerWhySchema>;

/** What the check of a command found. Read from its text alone, so it knows nothing of what a script or program in it does. */
export const dangerSchema = z.object({
  /** False: nobody can tell from the text, or the owner may well have asked for it. It is a question like any other then, which the Manager can answer too. */
  isCertain: z.boolean(),
  why: dangerWhySchema,
  /** The file, branch, process or program it is about, as the check understood it. Written by an agent. */
  target: z.string().nullable(),
});
export type Danger = z.infer<typeof dangerSchema>;

/**
 * No task needs these: MINION itself commits, merges and pushes, and what comes straight from the internet can be anything.
 * So such a command of a worker is declined at once, and nobody is asked. An agent without a team asks the owner.
 */
export const isNeverNeeded = ({ isCertain, why }: Danger): boolean => isCertain && (why === 'push' || why === 'download');

export interface CommandToCheck {
  shell: CommandShell;
  command: string;
  /** Where it runs. Null when nobody said. */
  cwd: string | null;
  /** The folder of the turn: a worktree, or the project's own. */
  root: string;
  /** What the agent may use for temporary files. */
  tempDir: string;
  /** The account's folder, with its sign-in. */
  accountDir: string;
  /** As in `TurnRequest`: `root` is the owner's own folder, and the owner asks this agent for commits and pushes. */
  isDirect: boolean;
}

/** Null when there is nothing against it. When it throws, the command must not run. */
export type CheckCommand = (command: CommandToCheck) => Danger | null;

/** True only for a command that does nothing but read in the folder of the turn. Nobody needs to be asked about it. */
export type IsHarmless = (command: CommandToCheck) => boolean;

/** For the agent whose command was stopped. The page has its own words. */
export const DANGER_REASONS: Record<DangerWhy, string> = {
  outside: 'it would delete, move or overwrite something outside your working folder',
  own_folder: 'it would delete your whole working folder',
  system: 'it would read or change what belongs to the system, the owner or MINION, such as a sign-in',
  branch: "it would delete, move or rename branches, tags or worktrees of the project's repository",
  push: 'it would publish commits',
  force_push: 'it would overwrite or delete what is already online',
  release: 'it would publish something for everybody',
  history: "it would throw away work or history in the project's repository",
  machine: 'it would change disks, services or settings of this computer',
  rights: 'it would change owners or rights outside your working folder',
  process: 'it would end every program of that name, also those that you did not start',
  download: 'it would run something straight from the internet',
  encoded: 'it hides what it runs',
  unknown_target: 'nobody can tell what it would delete',
  everything: 'it would delete everything in your working folder',
  unknown_process: 'nobody can tell which program it would end',
  unread: 'nobody can tell what it would run',
  git_folder: 'it names the .git folder, which MINION looks after',
};
