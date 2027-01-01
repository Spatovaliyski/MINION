import { statfsSync } from 'node:fs';
import path from 'node:path';
import { MIN_FREE_DISK_BYTES, OrcError, STORAGE_CHECK_MS, type Id, type Ms } from '@orc/contracts';
import type { Core } from '../core.ts';
import { measureTree } from '../machine/diskTree.ts';
import { jobFailure } from './problems.ts';

/** What Git's part says as well. */
const diskFull = (): OrcError => new OrcError('unavailable', 'The disk is full', { reason: 'disk' });
const shareFull = (): OrcError =>
  jobFailure('disk', 'Your projects may take up at most half of the disk space that it has for them, and that is used up. Make room on it, then try again');

/** How much of its disk this computer gives to each main. */
export interface Space {
  /** What may still come from this main now. Throws, in words for its owner, when that is nothing. */
  left(machineId: Id): Promise<number>;
  /** Passes a pack on, and breaks off when it gets larger than `left`. */
  within(pack: AsyncIterable<Uint8Array>, machineId: Id, left: number): AsyncGenerator<Uint8Array>;
  /** Throws like `left` when a piece of a file has no room. Otherwise it counts as used. */
  take(machineId: Id, bytes: number, left: number): void;
  /** Something of it was deleted. */
  forget(machineId: Id): void;
  stop(): void;
}

export interface SpaceParts {
  core: Pick<Core, 'clock'>;
  /** For everything of other computers. */
  folder: string;
  /** Free disk space that has to remain. */
  keepFree?: number;
  /** What tests change. */
  freeDisk?(): number;
}

/**
 * One main gets at most half of what there is for all of them: what its folder takes now, and what is free above the reserve. So
 * the limit moves with the disk and needs no setting, and however much one main sends, there is as much left for the others.
 */
export const createSpace = ({ core: { clock }, folder, keepFree = MIN_FREE_DISK_BYTES, freeDisk }: SpaceParts): Space => {
  const sizes = new Map<Id, { at: Ms; bytes: Promise<number>; since: number }>();
  const closing = new AbortController();
  const spare = (): number => {
    if (freeDisk) return freeDisk() - keepFree;
    // The folder of the data, because this one is only made with the first project.
    const { bavail, bsize } = statfsSync(path.dirname(folder));
    return bavail * bsize - keepFree;
  };
  /** Measuring looks at every file, so between two times only what comes is counted. */
  const usedBy = async (machineId: Id): Promise<number> => {
    let size = sizes.get(machineId);
    if (!size || Math.abs(clock() - size.at) > STORAGE_CHECK_MS) {
      const made = { at: clock(), bytes: measureTree(path.join(folder, machineId), closing.signal).then(({ bytes }) => bytes), since: 0 };
      size = made;
      sizes.set(machineId, made);
      made.bytes.catch(() => void (sizes.get(machineId) === made && sizes.delete(machineId)));
    }
    return (await size.bytes) + size.since;
  };
  const count = (machineId: Id, bytes: number): void => {
    const size = sizes.get(machineId);
    if (size) size.since += bytes;
  };
  const take: Space['take'] = (machineId, bytes, left) => {
    if (spare() < bytes) throw diskFull();
    if (left < bytes) throw shareFull();
    count(machineId, bytes);
  };

  return {
    left: async machineId => {
      const used = await usedBy(machineId);
      const free = spare();
      if (free <= 0) throw diskFull();
      const left = Math.floor((free + used) / 2 - used);
      if (left <= 0) throw shareFull();
      return left;
    },
    within: async function* (pack, machineId, left) {
      let bytes = 0;
      for await (const piece of pack) {
        bytes += piece.byteLength;
        if (bytes > left) throw shareFull();
        count(machineId, piece.byteLength);
        yield piece;
      }
    },
    take,
    forget: machineId => void sizes.delete(machineId),
    stop: () => closing.abort(),
  };
};
