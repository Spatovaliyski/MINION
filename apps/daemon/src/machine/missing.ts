import { APP_NAME, type Platform } from '@orc/contracts';
import { findMissingProgram } from '../merging/programs.ts';

/**
 * Why a command of a project failed, if a program that it starts isn't on this computer. Null when all are there. It can be read on
 * another computer, so it names this one.
 */
export const missingProgram = async (platform: Platform, line: string | null, dir: string): Promise<string | null> => {
  const program = line === null ? null : await findMissingProgram(platform, line, dir);
  if (program === null) return null;
  // Windows gives a program that runs already no new PATH.
  const then = platform.system === 'macos' ? `${APP_NAME} finds it then without a restart.` : `Then restart ${APP_NAME} there.`;
  return `The program "${program}" was not found on the computer "${await platform.computerName()}". Install it there, and see whether it works in a new terminal window. ${then} After that, let the task go on. The project needs it for: ${line}`;
};
