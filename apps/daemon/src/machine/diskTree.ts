import type { Stats } from 'node:fs';
import { lstat, opendir, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import type { Ms } from '@orc/contracts';

export interface TreeSize {
  bytes: number;
  /** When anything in it last changed. 0 when it isn't there. */
  changedAt: Ms;
}

/** Few, because the rest of the daemon reads and writes its files through the same four threads. */
const AT_ONCE = 4;

/**
 * pnpm gives one file a name in every node_modules that needs it. Counted in full each time, ten
 * task folders would seem to take ten times what they really do.
 */
const shareOf = ({ size, nlink }: Stats): number => size / Math.max(1, nlink);

/** Files come and go while others work, and some may not be read. Neither is a reason to stop. */
const look = (file: string): Promise<Stats | null> => lstat(file).catch(() => null);

/** The names in a folder. None when it is a link, a file or gone. */
export const namesIn = async (folder: string): Promise<string[]> => {
  const info = await look(folder);
  return info?.isDirectory() ? readdir(folder).catch(() => []) : [];
};

/** Piece by piece: one folder can hold more names than should be read at once. */
const eachIn = async (folder: string, signal: AbortSignal, visit: (file: string) => Promise<void>): Promise<void> => {
  let visits: Promise<void>[] = [];
  try {
    for await (const { name } of await opendir(folder)) {
      visits.push(visit(path.join(folder, name)));
      if (visits.length < AT_ONCE) continue;
      await Promise.all(visits);
      visits = [];
      signal.throwIfAborted();
    }
  } catch (error) {
    // Otherwise it was deleted while it was read.
    if (signal.aborted) throw error;
  }
  await Promise.all(visits);
};

/** Never follows a link or junction. Leaves out what is in `skip`. Rejects only when `signal` aborts. */
export const measureTree = async (root: string, signal: AbortSignal, skip: ReadonlySet<string> = new Set()): Promise<TreeSize> => {
  const total: TreeSize = { bytes: 0, changedAt: 0 };
  const folders: string[] = [];
  const visit = async (file: string): Promise<void> => {
    if (skip.has(file)) return;
    const info = await look(file);
    if (!info) return;
    // Unpacked files keep the dates they were packed with, so the date of the entry itself counts too.
    total.changedAt = Math.max(total.changedAt, info.mtimeMs, info.ctimeMs);
    if (info.isDirectory()) folders.push(file);
    else if (!info.isSymbolicLink()) total.bytes += shareOf(info);
  };
  signal.throwIfAborted();
  await visit(root);
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    signal.throwIfAborted();
    await eachIn(folder, signal, visit);
  }
  return total;
};

/**
 * Deletes everything it can and returns the bytes. A link is deleted itself, not what it leads to.
 * What a program still uses stays. Rejects only when `signal` aborts, which can be half way.
 */
export const removeTree = async (target: string, signal: AbortSignal): Promise<number> => {
  let bytes = 0;
  const folders: string[] = [];
  const visit = async (file: string): Promise<void> => {
    const info = await look(file);
    if (!info) return;
    if (info.isDirectory()) return void folders.push(file);
    const removed = await rm(file, { recursive: true, force: true }).then(() => true, () => false);
    if (removed && !info.isSymbolicLink()) bytes += shareOf(info);
  };
  signal.throwIfAborted();
  await visit(target);
  for (const folder of folders.splice(0)) {
    // All names first: while files disappear, reading piece by piece could miss some.
    const names = await readdir(folder).catch(() => []);
    for (let i = 0; i < names.length; i += AT_ONCE) {
      signal.throwIfAborted();
      await Promise.all(names.slice(i, i + AT_ONCE).map(name => visit(path.join(folder, name))));
    }
    for (const inner of folders.splice(0)) bytes += await removeTree(inner, signal);
    await rmdir(folder).catch(() => {});
  }
  return bytes;
};
