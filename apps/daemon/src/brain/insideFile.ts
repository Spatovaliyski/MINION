import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { looksSecret } from './secrets.ts';

/** A pipe would wait for a writer. Windows has neither of the two. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
/** Windows takes a backslash for a separator, and a colon for a drive or a hidden part of a file. */
const ODD = /[\\:\p{Cc}]/u;

/**
 * Where a file of a repository lies. Null for one that may not be shown: outside of the folder, also through a link, or what
 * usually holds a secret. The names come from the repository and its agents, so each of them can be meant to mislead.
 */
export const placeOf = async (folder: string, file: string): Promise<string | null> => {
  if (ODD.test(file) || file.split('/').some(part => part === '' || part === '.' || part === '..') || looksSecret(file)) return null;
  // The folder itself must not have been put aside for a link to another one.
  if (!(await lstat(folder)).isDirectory()) return null;
  const top = await realpath(folder);
  const place = await realpath(path.join(top, file));
  const way = path.relative(top, place);
  if (way === '' || path.isAbsolute(way)) return null;
  const parts = way.split(path.sep);
  // A link inside can lead to them too, and its name says nothing of that.
  return parts[0] === '..' || parts.some(part => part.toLowerCase() === '.git') || looksSecret(parts.join('/')) ? null : place;
};

/** Whether there is a file of this name that may be shown. */
export const isInside = async (folder: string, file: string): Promise<boolean> => {
  try {
    const place = await placeOf(folder, file);
    return place !== null && (await lstat(place)).isFile();
  } catch {
    return false;
  }
};

/** At most `maxBytes` + 1 bytes of a file of this folder as it is now. Null when there is none that may be shown. */
export const readInside = async (folder: string, file: string, maxBytes: number): Promise<Buffer | null> => {
  try {
    const place = await placeOf(folder, file);
    if (place === null) return null;
    const handle = await open(place, OPEN_FLAGS);
    try {
      // Of the open file: another one can take its name at any time.
      if (!(await handle.stat()).isFile()) return null;
      const buffer = Buffer.alloc(Math.min((await handle.stat()).size, maxBytes) + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        length += bytesRead;
        if (bytesRead === 0 || length === buffer.length) return buffer.subarray(0, length);
      }
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
};
