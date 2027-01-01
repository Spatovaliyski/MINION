import { createHash, type Hash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { Id, LinkBody, ProjectConfigSummary } from '@orc/contracts';
import { shortName } from './copies.ts';

/** In the folder of a computer, beside the copies of its projects. */
export const STAGING = 'handover-';
export type Part = LinkBody<'handover.chunk'>['part'];
export type Begin = Pick<LinkBody<'handover.begin'>, 'baseBranch' | 'base' | 'bytes' | 'heads'>;

/** What both sides have to remember until the end, also after a crash. */
export interface Manifest {
  begin: Begin;
  /** What this computer has made for the project, and may delete again. */
  made: { folder: string; wasThere: boolean } | null;
  /** Of the project, once all of it was checked. */
  config: ProjectConfigSummary | null;
}

/** Where a project waits that is on its way. Nothing looks into it but the handover itself, so nothing of it counts or runs. */
export const stagingOf = (folder: string, machineId: Id, handoverId: Id) => {
  const root = path.join(folder, machineId, `${STAGING}${shortName(handoverId)}`);
  const manifest = path.join(root, 'manifest.json');
  return {
    root,
    pack: path.join(root, 'pack'),
    rows: path.join(root, 'rows'),
    /** Their ids have been checked, and can only be names. */
    fileOf: (part: Part): string => {
      switch (part.kind) {
        case 'commits':
          return path.join(root, 'pack');
        case 'rows':
          return path.join(root, 'rows');
        case 'picture':
          return path.join(root, 'pictures', part.pictureId);
        case 'log':
          return path.join(root, 'logs', part.gateRunId);
      }
    },
    make: (): void => {
      for (const name of ['pictures', 'logs']) mkdirSync(path.join(root, name), { recursive: true, mode: 0o700 });
    },
    write: (value: Manifest): void => {
      writeFileSync(`${manifest}.new`, JSON.stringify(value), { mode: 0o600, flush: true });
      renameSync(`${manifest}.new`, manifest);
    },
    /** Null when there is none, or it can't be read. */
    read: (): Manifest | null => {
      try {
        return JSON.parse(readFileSync(manifest, 'utf8')) as Manifest;
      } catch {
        return null;
      }
    },
  };
};
export type Staging = ReturnType<typeof stagingOf>;

const keyOf = (part: Part): string => JSON.stringify([part.kind, part.kind === 'picture' ? part.pictureId : part.kind === 'log' ? part.gateRunId : null]);

/** The one sum of everything that is handed over, in the order in which it goes. Both sides make it from what they have, and the release names it. */
export const createDigest = ({ baseBranch, base, bytes, heads }: Begin) => {
  const hash: Hash = createHash('sha256').update(JSON.stringify([baseBranch, base, bytes, heads.map(({ taskId, sha }) => [taskId, sha])]));
  let size = 0;
  return {
    add: (part: Part, piece: Uint8Array, isLast: boolean): void => {
      if (size === 0) hash.update(keyOf(part));
      hash.update(piece);
      size += piece.byteLength;
      if (!isLast) return;
      hash.update(JSON.stringify([size]));
      size = 0;
    },
    end: (): string => hash.digest('hex'),
  };
};

/** Written at once: whoever sends then waits for the disk, and nothing piles up in memory. */
export const createFile = (file: string) => {
  const handle = openSync(file, 'wx', 0o600);
  let isOpen = true;
  const close = (): void => {
    if (isOpen) closeSync(handle);
    isOpen = false;
  };
  return {
    write: (piece: Uint8Array): void => {
      for (let at = 0; at < piece.byteLength; ) at += writeSync(handle, piece, at);
    },
    /** With all of it on the disk. */
    finish: (): void => {
      fsyncSync(handle);
      close();
    },
    close,
  };
};

const READ_BYTES = 1024 ** 2;
/** Far above the longest message or diff. */
const MAX_LINE_BYTES = 64 * 1024 ** 2;
/** Without waiting, because they are stored in one transaction. */
export function* linesOf(file: string): Generator<string> {
  const handle = openSync(file, 'r');
  try {
    const piece = Buffer.allocUnsafe(READ_BYTES);
    let held: Buffer[] = [];
    let size = 0;
    for (let read = readSync(handle, piece); read > 0; read = readSync(handle, piece)) {
      let from = 0;
      for (let end = piece.indexOf(10); end !== -1 && end < read; end = piece.indexOf(10, from)) {
        yield Buffer.concat([...held, piece.subarray(from, end)]).toString('utf8');
        held = [];
        size = 0;
        from = end + 1;
      }
      if (from === read) continue;
      held.push(Buffer.from(piece.subarray(from, read)));
      size += read - from;
      if (size > MAX_LINE_BYTES) throw new Error('A row is too long');
    }
    if (size > 0) yield Buffer.concat(held).toString('utf8');
  } finally {
    closeSync(handle);
  }
}
