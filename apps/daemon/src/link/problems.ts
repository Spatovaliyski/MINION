import { APP_NAME, LINK_MAX_PACK_BYTES, LINK_MAX_RETURNED_COMMITS, LINK_MAX_RETURNED_PACK_BYTES, MIN_FREE_DISK_BYTES, OrcError, type JobProblem } from '@orc/contracts';
import { transferProblem, type TransferProblem } from '@orc/git';
import { redact } from '../redact.ts';
import { cutStart } from '../tasks/text.ts';

/** project: with its history, from its main. work: the commits of one task, from a helper. */
export type Cargo = 'project' | 'work';

/** As long as the list of messages allows. */
const MAX_NOTE = 4000;
const START_OF_NOTE = 300;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

const TEXTS: Record<TransferProblem, (cargo: Cargo, detail: string) => string> = {
  disk: () => `There is too little free space on the disk. ${APP_NAME} always leaves ${MIN_FREE_DISK_BYTES / GB} GB free. Make room, then try again`,
  too_large: (cargo, detail) =>
    cargo === 'project'
      ? `The project with its history is too large to send (at most ${LINK_MAX_PACK_BYTES / GB} GB). ${detail}`
      : `The work is too large to come back (at most ${LINK_MAX_RETURNED_PACK_BYTES / MB} MB and ${LINK_MAX_RETURNED_COMMITS} commits). ${detail}`,
  damaged: (cargo, detail) =>
    cargo === 'project'
      ? `Git does not accept the history of this project, as happens with faults in old commits. The project can only be worked on where it is. ${detail}`
      : `The commits did not pass the check, so nothing of them was used. ${detail}`,
  paths: (_, detail) => `A file or folder has a name that can do harm or can't exist on Windows or a Mac. ${detail}`,
  moved: () => 'The branch has moved in the meantime, so nothing was changed',
  checked_out: () => 'The branch of this task is open in a folder on this computer, so nothing was changed. Close that folder first',
  ref: (_, detail) => `A branch with almost the same name is in the way. ${detail}`,
  shallow: () => 'This copy of the project lacks part of its history (a shallow clone). Get the rest with "git fetch --unshallow", then try again',
};

/** What the owner reads, or null when it is nothing about the commits themselves. */
export const textOf = (error: unknown, cargo: Cargo): string | null => {
  const problem = transferProblem(error);
  return problem === null ? null : TEXTS[problem](cargo, (error as Error).message);
};

/** In words for the owner, on this computer. Everything that isn't about the commits stays as it was. */
export const readable = (error: unknown, cargo: Cargo): unknown => {
  const text = textOf(error, cargo);
  return text === null ? error : new OrcError((error as OrcError).code, text, (error as OrcError).details);
};

/** For the other computer. Only what was written to be read leaves this one. */
export const failureOf = (error: unknown, cargo: Cargo): { problem: JobProblem; note: string } => {
  const problem = transferProblem(error);
  const text = textOf(error, cargo) ?? (error instanceof OrcError && error.code !== 'internal' ? error.message : 'It failed. The log of that computer has the details');
  const own = error instanceof OrcError ? (error.details as { job?: JobProblem } | undefined)?.job : undefined;
  return { problem: own ?? (problem === 'disk' ? 'disk' : problem === null ? 'failed' : 'commits'), note: noteOf(text) };
};

/** An expected failure with the reason that the other computer learns. */
export const jobFailure = (job: JobProblem, message: string): OrcError => new OrcError('rule_broken', message, { job });

/** With its beginning, which says what happened, and its end, where the error is. */
export const noteOf = (text: string): string => {
  const safe = redact(text);
  return safe.length <= MAX_NOTE ? safe : `${safe.slice(0, START_OF_NOTE).replace(/[\uD800-\uDBFF]$/, '')}\n${cutStart(safe, MAX_NOTE - START_OF_NOTE - 100)}`;
};

/** What a helper said went wrong. It wrote the text, so it is marked as such, and nothing in it is taken for an instruction. */
export const saidThere = ({ problem, note }: { problem: JobProblem; note: string }): OrcError =>
  new OrcError(problem === 'disk' ? 'unavailable' : 'rule_broken', `The other computer says: ${redact(note)}`, { job: problem });
