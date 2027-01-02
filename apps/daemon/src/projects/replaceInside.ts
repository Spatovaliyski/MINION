import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { APP_SLUG, OrcError } from '@orc/contracts';
import { placeOf, readInside } from '../brain/insideFile.ts';

/** On Windows a virus scanner or an agent's own read holds a file for a moment. */
const TRIES = 10;
const RETRY_MS = 50;
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);

export const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export const plain = (place: string): string => place.normalize('NFC').toLowerCase();

/**
 * Where to write a file of this folder. Stricter than for reading: a link on the way could lead to a place that the
 * owner doesn't see, and an agent can make one.
 */
const needPlace = async (folder: string, file: string): Promise<string> => {
  const place = await placeOf(folder, file).catch(() => null);
  if (place === null || plain(place) !== plain(path.join(await realpath(folder), ...file.split('/'))) || !(await lstat(place)).isFile()) {
    throw new OrcError('rule_broken', 'This file can not be changed here');
  }
  return place;
};

/** On the same disk, and where neither Git nor an agent comes across a half-written file. */
const scratchOf = async (folder: string): Promise<string> => {
  const own = path.join(folder, '.git');
  return (await lstat(own).catch(() => null))?.isDirectory() ? own : path.dirname(folder);
};

export const move = async (from: string, to: string): Promise<void> => {
  for (let left = TRIES; ; left--) {
    try {
      return await rename(from, to);
    } catch (error) {
      const { code = '' } = error as NodeJS.ErrnoException;
      if (HELD.has(code) && left > 1) await sleep(RETRY_MS);
      else throw new OrcError('unavailable', HELD.has(code) ? 'Another program holds this file, or it is write-protected' : 'This file could not be written');
    }
  }
};

/** Everything of a repository may be hostile, and two saves may come at once. */
let last: Promise<unknown> = Promise.resolve();
/** One after the other, whatever they change. */
export const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const done = last.then(work, work);
  last = done.catch(() => {});
  return done;
};

/**
 * Puts another content in the place of a file, whole or not at all, and only while it is still the one with this hash. Otherwise
 * `stale`, with the hash it has now. `made` gets what is there. Returns the new hash.
 */
export const replaceInside = (folder: string, file: string, { hash, maxBytes, made }: { hash: string; maxBytes: number; made(current: Buffer): Buffer }): Promise<string> => {
  const work = async (): Promise<string> => {
    const needSame = async (): Promise<{ place: string; current: Buffer }> => {
      const place = await needPlace(folder, file);
      const current = await readInside(folder, file, maxBytes);
      if (current === null || current.length > maxBytes) throw new OrcError('rule_broken', 'This file can not be changed here');
      const now = hashOf(current);
      if (now !== hash) throw new OrcError('stale', 'This file has been changed meanwhile', { hash: now });
      return { place, current };
    };
    const { place, current } = await needSame();
    const next = made(current);
    const draft = path.join(await scratchOf(folder), `${APP_SLUG}-save-${randomUUID()}`);
    try {
      await writeFile(draft, next, { flag: 'wx', flush: true });
      // Such as the right to run a script.
      await chmod(draft, (await lstat(place)).mode);
      // As late as possible: an agent may have written it, or put a link on the way, meanwhile.
      await needSame();
      await move(draft, place);
    } finally {
      await rm(draft, { force: true }).catch(() => {});
    }
    return hashOf(next);
  };
  return inTurn(work);
};
