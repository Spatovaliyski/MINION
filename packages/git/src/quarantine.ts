import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, open, readdir, readFile, rename, statfs, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { OrcError, type Platform } from '@orc/contracts';
import { diskFull } from './runner.ts';

/** Ours, so that clearing never takes anything else in the same place. */
const NAME = /^(?:in|out)-[0-9a-f]{32}$/;
/** Says where a pack is copied to, for when a crash leaves half of it there. */
const TARGET_FILE = 'target';
const DISK_CHECK_BYTES = 32 * 1024 * 1024;
const HEADER_BYTES = 12;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
const isThere = (file: string) => lstat(file).then(() => true, () => false);

/** A full disk, in the one form that callers know. Everything else as it was. */
export const readable = (error: unknown): unknown => (['ENOSPC', 'EDQUOT'].includes(codeOf(error) ?? '') ? diskFull() : error);

export const needRoom = async (folder: string, keepFree: number, bytes = 0): Promise<void> => {
  const { bavail, bsize } = await statfs(folder);
  if (bavail * bsize - bytes < keepFree) throw diskFull();
};

const damaged = (why: string) => new OrcError('rule_broken', `The commits did not arrive as they were sent: ${why}`, { reason: 'damaged' });

/** Git recognises leftovers by `tmp_` as well, and `git prune` takes them. */
const partName = (folder: string) => `tmp_pack_${path.basename(folder)}`;

/**
 * Folders for packs on their way. What comes in lies outside the repository, as objects that no command sees
 * which wasn't told of them, until it has been checked.
 */
export const createQuarantine = (platform: Pick<Platform, 'removeDir'>) => {
  const active = new Set<string>();

  const clear = async (parent: string, folder: string) => {
    const target = await readFile(path.join(folder, TARGET_FILE), 'utf8').catch(() => null);
    // Written by us, and still only a file that can have no other owner is deleted.
    if (target !== null && path.isAbsolute(target)) await unlink(path.join(target, partName(folder))).catch(() => {});
    await platform.removeDir(folder, parent);
  };

  return {
    /** A new folder in `parent`, gone again when `job` ends, however it ends. */
    use: async <T>(parent: string, job: (folder: string) => Promise<T>): Promise<T> => {
      const folder = path.join(parent, `in-${randomBytes(16).toString('hex')}`);
      active.add(folder);
      try {
        await mkdir(path.join(folder, 'objects', 'pack'), { recursive: true, mode: 0o700 });
        return await job(folder);
      } catch (error) {
        throw readable(error);
      } finally {
        // What a virus scanner holds open now goes with the next start.
        await clear(parent, folder).catch(() => {});
        active.delete(folder);
      }
    },
    /** As `use`, for a pack that stays until the caller is done with it. */
    hold: async (parent: string): Promise<{ folder: string; remove(): Promise<void> }> => {
      const folder = path.join(parent, `out-${randomBytes(16).toString('hex')}`);
      active.add(folder);
      const remove = async () => {
        await clear(parent, folder).catch(() => {});
        active.delete(folder);
      };
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
      } catch (error) {
        await remove();
        throw readable(error);
      }
      return { folder, remove };
    },
    /** What a crash has left. Leaves transfers alone that are running. */
    clear: async (parent: string): Promise<void> => {
      const names = await readdir(parent).catch((error: unknown) => {
        if (codeOf(error) === 'ENOENT') return [];
        throw error;
      });
      for (const name of names) {
        const folder = path.join(parent, name);
        if (NAME.test(name) && !active.has(folder)) await clear(parent, folder);
      }
    },
  };
};

/** Ends at once when `signal` aborts, also while the other side is silent. */
const untilAborted = async function* (pack: AsyncIterable<Uint8Array>, signal: AbortSignal | undefined): AsyncGenerator<Uint8Array> {
  const source = pack[Symbol.asyncIterator]();
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal?.reason);
  });
  aborted.catch(() => {});
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let isDone = false;
  try {
    for (;;) {
      const next = await Promise.race([source.next(), aborted]);
      isDone = next.done === true;
      if (next.done) return;
      yield next.value;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // Not waited for: a silent source answers this only after its next piece.
    if (!isDone) void source.return?.()?.catch(() => {});
  }
};

export interface SpoolLimits {
  packBytes: number;
  entries: number;
}

/**
 * Writes an incoming pack to a file, as fast as the disk takes it. A pack that announces too much is
 * refused at its first bytes. Returns how many objects it announces.
 */
export const spool = async (pack: AsyncIterable<Uint8Array>, file: string, { packBytes, entries }: SpoolLimits, keepFree: number, signal?: AbortSignal): Promise<{ entries: number }> => {
  let header = Buffer.alloc(0);
  let bytes = 0;
  const tooLarge = (what: string) => new OrcError('rule_broken', `These commits are too large: ${what}`, { reason: 'too_large' });
  await needRoom(path.dirname(file), keepFree);
  await pipeline(
    untilAborted(pack, signal),
    async function* (pieces: AsyncIterable<Uint8Array>) {
      let checkAt = DISK_CHECK_BYTES;
      for await (const piece of pieces) {
        bytes += piece.byteLength;
        if (bytes > packBytes) throw tooLarge(`more than ${packBytes} bytes`);
        if (header.length < HEADER_BYTES) {
          header = Buffer.concat([header, piece.subarray(0, HEADER_BYTES - header.length)]);
          if (header.length === HEADER_BYTES) {
            // Git sets memory aside by this number before it has seen one object.
            if (header.toString('latin1', 0, 4) !== 'PACK') throw damaged('this is no pack');
            if (header.readUInt32BE(8) > entries) throw tooLarge(`more than ${entries} files, folders and commits`);
          }
        }
        if (bytes >= checkAt) {
          checkAt = bytes + DISK_CHECK_BYTES;
          await needRoom(path.dirname(file), keepFree);
        }
        yield piece;
      }
    },
    createWriteStream(file, { flags: 'wx', flush: true }),
  );
  if (header.length < HEADER_BYTES) throw damaged('it broke off at the start');
  return { entries: header.readUInt32BE(8) };
};

/** On another disk, or on one that can't give a file two names, it is copied first. Half a file never has the final name. */
const placeFile = async (from: string, to: string, part: string): Promise<void> => {
  try {
    await link(from, to);
    return;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return;
  }
  try {
    await copyFile(from, part);
    // Git makes the index read-only, and Windows then refuses to open it for writing.
    await chmod(part, 0o644);
    const copy = await open(part, 'r+');
    await copy.sync().finally(() => copy.close());
    await rename(part, to);
  } catch (error) {
    await unlink(part).catch(() => {});
    throw readable(error);
  }
};

/**
 * Makes a checked pack part of the repository. Git only looks at a pack whose index is there, so that comes last.
 * `id` is made from the content, so a pack of this name is the same one, from a transfer that a crash cut off.
 */
export const movePackIn = async (folder: string, pack: string, id: string, objects: string, keepFree: number): Promise<void> => {
  const into = path.join(objects, 'pack');
  const name = path.join(into, `pack-${id}`);
  if (await isThere(`${name}.idx`)) return;
  await mkdir(into, { recursive: true });
  const index = pack.replace(/\.pack$/, '.idx');
  await needRoom(into, keepFree, (await lstat(pack)).size + (await lstat(index)).size);
  await writeFile(path.join(folder, TARGET_FILE), into);
  const part = path.join(into, partName(folder));
  await placeFile(pack, `${name}.pack`, part);
  await placeFile(index, `${name}.idx`, part);
};
