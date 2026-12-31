import { execFile } from 'node:child_process';
import { chmod, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { OrcError } from '@orc/contracts';
import type { Os } from './environment.ts';

const run = promisify(execFile);

/** Windows refuses these while a program that is just ending, or a virus scanner, still has a file open. */
const STILL_IN_USE = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);
const REMOVE_TIMEOUT_MS = 10_000;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';

/** Resolves links in the way to `target`, but not `target` itself: a link is removed, not what it points to. */
const realLocation = async (target: string): Promise<string | null> => {
  try {
    return path.join(await realpath(path.dirname(target)), path.basename(target));
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
};

const isInside = (child: string, parent: string) => {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

export const removeDir = async (target: string, parent: string): Promise<void> => {
  const refusal = () => new OrcError('invalid', `Refused to delete ${target}, because it is not inside ${parent}`);
  if (!path.isAbsolute(target) || !path.isAbsolute(parent)) throw refusal();
  if (!isInside(path.resolve(target), path.resolve(parent))) throw refusal();
  const location = await realLocation(path.resolve(target));
  if (location === null) return;
  if (!isInside(location, await realpath(parent))) throw refusal();

  const giveUp = Date.now() + REMOVE_TIMEOUT_MS;
  for (let delay = 50; ; delay = Math.min(delay * 2, 1000)) {
    try {
      return await rm(location, { recursive: true, force: true });
    } catch (error) {
      if (!STILL_IN_USE.has(codeOf(error)) || Date.now() + delay > giveUp) throw error;
      await sleep(delay);
    }
  }
};

/** A tool of Windows by its full path. */
const windowsTool = (systemRoot: string, name: string) => path.win32.join(systemRoot, 'System32', `${name}.exe`);

/**
 * Changes the permissions of a folder. Windows then writes those of everything inside too, which
 * can take minutes for a big folder. So there is no time limit: it would stop half way.
 */
const setAccess = (folder: string, systemRoot: string, change: string[]) => run(windowsTool(systemRoot, 'icacls'), [folder, ...change], { windowsHide: true });

/** Whether the folder takes no permissions from its parent and gives full access to these accounts. Looks at nothing inside. */
const isPrivateTo = async (folder: string, systemRoot: string, accounts: string[]): Promise<boolean> => {
  try {
    // Not icacls: it prints names in the language of Windows, and this one the ids, or SY and BA for the two known to all.
    const { stdout } = await run(windowsTool(systemRoot, 'cacls'), [folder, '/S'], { windowsHide: true, timeout: 10_000 });
    const access = /"(D:P[^"]*)"\s*$/.exec(stdout)?.[1];
    return access !== undefined && accounts.every(account => access.includes(`(A;OICI;FA;;;${account})`));
  } catch {
    // Then they are set again, which is slow but right.
    return false;
  }
};

/**
 * A folder inside a private one that every account of this computer may read, and only its owner
 * change. For programs: the sandbox of Codex can run commands as another account of Windows.
 */
export const sharedDir = async (folder: string, system: Os, systemRoot: string): Promise<void> => {
  await mkdir(folder, { recursive: true });
  if (system === 'macos') return;
  const USERS = 'S-1-5-32-545';
  await setAccess(folder, systemRoot, ['/grant:r', `*${USERS}:(OI)(CI)RX`]);
};

export const privateDir = async (folder: string, system: Os, systemRoot: string): Promise<void> => {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (system === 'macos') return chmod(folder, 0o700);
  // Ids, because account names depend on the language of Windows and may not survive the code page.
  const { stdout } = await run(windowsTool(systemRoot, 'whoami'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10_000 });
  const user = /S-1-[\d-]+/.exec(stdout)?.[0];
  if (!user) throw new OrcError('internal', 'Could not find out which Windows account this is');
  // At every start, and the data folder can hold hundreds of thousands of files.
  if (await isPrivateTo(folder, systemRoot, [user, 'SY', 'BA'])) return;
  const SYSTEM = 'S-1-5-18';
  const ADMINISTRATORS = 'S-1-5-32-544';
  const grants = [user, SYSTEM, ADMINISTRATORS].map(id => `*${id}:(OI)(CI)F`);
  await setAccess(folder, systemRoot, ['/inheritance:r', '/grant:r', ...grants]);
};
