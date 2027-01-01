import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { agentTempName, MAX_PICTURE_BYTES, type ProviderAccount } from '@orc/contracts';
import { scratchFolder } from '../machine/agentTemp.ts';

/** Where the agent that looked at a picture works. */
export interface SeenPlaces {
  cwd: string;
  account: Pick<ProviderAccount, 'id' | 'provider' | 'homeDir'>;
}

const isInside = (file: string, folder: string): boolean => {
  const way = path.relative(folder, file);
  return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
};

/** A folder that doesn't exist holds nothing, so its plain path is as good. */
const realOf = (folder: string): string => {
  try {
    return realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
};

/** A pipe would wait for a writer. Windows has neither of the two. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

/**
 * Reads a file that a provider says its agent has looked at. An agent chooses the path, so this must not reach
 * more than the agent may: nothing over the network, nothing of MINION's own folder or the account's login
 * except where the agent works, and no link that leads out of there. Null when it may not be read or is too large.
 * `onlyOwn`: it goes to another computer, so nothing but what lies where the agent works.
 */
export const readSeenFile = (given: string, { cwd, account }: SeenPlaces, dataDir: string, { onlyOwn = false } = {}): Buffer | null => {
  const named = path.resolve(cwd, given);
  if (named.startsWith('\\\\')) return null;
  const file = realpathSync.native(named);
  if (file.startsWith('\\\\')) return null;

  const own = [cwd, path.join(scratchFolder(dataDir), agentTempName(account))];
  const isOwn = own.some(folder => isInside(file, realOf(folder)));
  const isNamedAsOwn = own.some(folder => isInside(named, folder));
  if (!isOwn && (onlyOwn || isNamedAsOwn || [dataDir, account.homeDir].some(folder => isInside(file, realOf(folder))))) return null;

  const handle = openSync(file, OPEN_FLAGS);
  try {
    // Of the open file: another one can take its name at any time.
    const found = fstatSync(handle);
    return found.isFile() && found.size <= MAX_PICTURE_BYTES ? readFileSync(handle) : null;
  } finally {
    closeSync(handle);
  }
};
