import { createHash } from 'node:crypto';
import { LINK_MAX_BINARY_BYTES, OrcError, type Id, type Ms, type Sha } from '@orc/contracts';
import type { OutgoingPack } from '@orc/git';
import { PIECES_ON_THE_WAY, type Heard, type Talk } from './jobs.ts';
import { saidThere } from './problems.ts';

/** What tests make shorter. */
export interface TransferTiming {
  /** For the next piece, once a transfer has begun. */
  pieceMs: Ms;
  /** For an answer that needs work first, such as packing, checking or waiting for another transfer. */
  workMs: Ms;
}
export const TRANSFER_TIMING: TransferTiming = { pieceMs: 60_000, workMs: 30 * 60_000 };

export const damaged = (message: string): OrcError => new OrcError('rule_broken', message, { reason: 'damaged' });
const unexpected = (): OrcError => damaged('The other computer answered with something else than was asked');

/** Any bytes in pieces as large as a message may be. */
export async function* inPieces(source: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  let held: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of source) {
    held.push(chunk);
    size += chunk.byteLength;
    if (size < LINK_MAX_BINARY_BYTES) continue;
    let all = Buffer.concat(held);
    for (; all.length >= LINK_MAX_BINARY_BYTES; all = all.subarray(LINK_MAX_BINARY_BYTES)) yield all.subarray(0, LINK_MAX_BINARY_BYTES);
    held = all.length > 0 ? [all] : [];
    size = all.length;
  }
  if (size > 0) yield Buffer.concat(held);
}

/** Lets only so many pieces go ahead of what the other side has dealt with. Resolves false when it has something to say. */
export const createWindow = (talk: Talk, timeoutMs: Ms) => {
  const open: number[] = [];
  return {
    room: async (): Promise<boolean> => {
      if (open.length >= PIECES_ON_THE_WAY) await talk.acked(open.shift()!, timeoutMs);
      return !talk.hasNews();
    },
    sent: (seq: number): void => void open.push(seq),
  };
};

/** Sends the whole pack, or stops as soon as the other side says something, which can only be that it failed. */
export const sendPack = async (talk: Talk, pack: OutgoingPack, head: Sha, { workMs }: TransferTiming, isReturned: boolean): Promise<void> => {
  talk.say('pack.begin', { head, ...(isReturned && pack.commits > 0 && { commits: pack.commits }) });
  const window = createWindow(talk, workMs);
  let sent = 0;
  for await (const piece of inPieces(pack.read())) {
    if (!(await window.room())) return;
    sent += piece.length;
    window.sent(talk.say('pack.chunk', { bytes: piece.length, isLast: sent === pack.bytes }, piece));
  }
  talk.say('pack.end', { bytes: pack.bytes, sha256: pack.sha256 });
};

/** The first answer that isn't left over from an exchange before. */
export const nextAnswer = async (talk: Talk, timeoutMs: Ms): Promise<Heard> => {
  for (let skipped = 0; ; skipped++) {
    const heard = await talk.next(timeoutMs);
    if (heard.message.t !== 'pack.chunk' && heard.message.t !== 'pack.end') return heard;
    if (skipped > 2 * PIECES_ON_THE_WAY) throw unexpected();
  }
};

/** What the other side says instead of what was asked for. */
export const refusalIn = ({ message }: Heard): OrcError =>
  message.t === 'sync.failed' || message.t === 'prepare.failed' || message.t === 'commit.failed' ? saidThere(message) : unexpected();

/**
 * The pack that `pack.begin` announced. Ends without an error only when all of it came, so that whoever reads it never
 * takes half of one. Each piece is confirmed once the next one is wanted, which is when it was written to the disk.
 */
export async function* incomingPack(talk: Talk, { pieceMs }: TransferTiming, onWhole: () => void = () => {}): AsyncGenerator<Uint8Array> {
  const hash = createHash('sha256');
  let bytes = 0;
  for (;;) {
    const heard = await talk.next(pieceMs);
    const { message } = heard;
    if (message.t === 'pack.chunk' && heard.bytes) {
      hash.update(heard.bytes);
      bytes += heard.bytes.length;
      yield heard.bytes;
      talk.ack(message.seq);
    } else if (message.t === 'pack.end') {
      if (message.bytes !== bytes || message.sha256 !== hash.digest('hex')) throw damaged('The commits did not arrive as they were sent');
      return onWhole();
    } else throw refusalIn(heard);
  }
}

/** Who may transfer now: one for each other computer, and `total` in all. In the order they came, past those that have to wait for their own. */
export const createTurns = (total: number) => {
  const active = new Set<Id>();
  const waiting: { machineId: Id; begin(): void }[] = [];
  const pump = (): void => {
    for (const next of [...waiting]) {
      if (active.size >= total) return;
      if (active.has(next.machineId)) continue;
      waiting.splice(waiting.indexOf(next), 1);
      active.add(next.machineId);
      next.begin();
    }
  };
  return {
    /** Runs `job` when it is its turn. */
    take: async <T>(machineId: Id, signal: AbortSignal, job: () => Promise<T>): Promise<T> => {
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          waiting.splice(waiting.indexOf(entry), 1);
          reject(signal.reason);
        };
        const entry = {
          machineId,
          begin: () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          },
        };
        signal.throwIfAborted();
        signal.addEventListener('abort', onAbort, { once: true });
        waiting.push(entry);
        pump();
      });
      try {
        return await job();
      } finally {
        active.delete(machineId);
        pump();
      }
    },
  };
};
export type Turns = ReturnType<typeof createTurns>;

/** What both directions of a transfer share. */
export interface TransferLimits {
  timing: TransferTiming;
  /** Of what comes in, from every computer together. */
  receiving: Turns;
  /** Left out: what Git's part says. */
  keepFree?: number;
}
