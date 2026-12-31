import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Id } from '@orc/contracts';

/** Identifies a folder whatever its spelling: case, links and Windows short names. Null when it doesn't exist. */
export const folderKey = async (folder: string): Promise<string | null> => {
  const info = await stat(folder, { bigint: true }).catch(() => null);
  return info?.isDirectory() ? `${info.dev}:${info.ino}` : null;
};

/** Also works for a folder that is gone, by resolving the part of the path that is left. */
const canonical = async (target: string): Promise<string> => {
  const full = path.resolve(target);
  try {
    return await realpath(full);
  } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(await canonical(parent), path.basename(full));
  }
};

export const sameFolder = async (a: string, b: string): Promise<boolean> => {
  const [keyA, keyB] = await Promise.all([folderKey(a), folderKey(b)]);
  if (keyA !== null || keyB !== null) return keyA === keyB;
  return (await canonical(a)) === (await canonical(b));
};

/** What a worktree is called while it is deleted. After a crash, this is all that is left of it. */
export const asideOf = (dir: string): string => `${path.resolve(dir)}.removing`;

/** Windows reserves these, whatever follows a dot. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * The folder for a task's worktree. Short, because paths in node_modules come close to the
 * classic Windows limit by themselves. Ids that differ only in case get different folders.
 */
export const worktreeDir = (parent: string, taskId: Id): string => {
  const usable = /^[a-z0-9][a-z0-9_-]{0,11}$/.test(taskId) && !RESERVED.test(taskId);
  return path.join(parent, usable ? taskId : createHash('sha256').update(taskId).digest('hex').slice(0, 12));
};
