import { maySend, type Id, type Lending, type LinkMessage, type LinkSide, type JobRefusal, type Reader, type RemoteJobRecord } from '@orc/contracts';

/** What a linked computer can be at all. Which of these it is now depends on what its message names. */
export const LINKED_SIDES: readonly LinkSide[] = ['main', 'helper', 'old_main', 'new_main'];

/**
 * ok: it may say this. forbidden: not from this side. gone: no such job, which is the same answer for a job of another computer.
 * ignored: a repeated message, one about a job in an earlier run, or one that needs no answer.
 */
export type Verdict = { is: 'ok'; job?: RemoteJobRecord } | { is: 'forbidden' | 'gone' | 'ignored' };

const ok: Verdict = { is: 'ok' };
const forbidden: Verdict = { is: 'forbidden' };

/**
 * Whether a linked computer may say this now, by the records of this one. What it says about itself doesn't count, and a job or
 * a handover is always looked up together with the computer that the connection belongs to. `lastPiece`: the last number of this job
 * that is not in the records yet.
 */
export const judge = (read: Pick<Reader, 'remoteJob' | 'handover'>, from: Id, message: LinkMessage, lastPiece = 0): Verdict => {
  const handoverId = 'handoverId' in message ? message.handoverId : message.t === 'handover.release' ? message.release.handoverId : null;
  if (handoverId !== null && message.t !== 'handover.propose') {
    const handover = read.handover(handoverId);
    if (!handover || handover.machineId !== from) return forbidden;
    return maySend(handover.direction === 'out' ? 'new_main' : 'old_main', message.t) ? ok : forbidden;
  }
  // A new job has no record yet. What may be offered is up to `refusalOf`.
  if (!('jobId' in message) || message.t === 'job.offer') return ok;

  const job = read.remoteJob(from, message.jobId);
  // Answering this one with the same would go back and forth for ever.
  if (!job || job.endedAt !== null) return { is: message.t === 'job.gone' ? 'ignored' : 'gone' };
  if (!maySend(job.direction === 'out' ? 'helper' : 'main', message.t)) return forbidden;
  if (message.epoch !== job.epoch) return { is: 'ignored' };
  // It names a number of this side, and can come again.
  if (message.t === 'ack') return message.seq <= job.sentSeq ? { is: 'ok', job } : forbidden;
  if ('seq' in message && message.seq <= Math.max(job.lastSeq, lastPiece)) return { is: 'ignored' };
  return { is: 'ok', job };
};

/** Why this computer doesn't do a piece of work for that one, going by what its own owner has chosen. Null when it may. */
export const refusalOf = (lending: Omit<Lending, 'accounts' | 'slots'>, { work, full, foreign }: { work: { kind: 'check' } | { kind: 'report' | 'change'; role: string }; full: boolean; foreign: boolean }): JobRefusal | null => {
  if (lending.mode === 'off' || (lending.mode === 'checks' && work.kind !== 'check')) return 'lending';
  if (work.kind === 'report' && !lending.reports) return 'lending';
  if (work.kind === 'change' && !lending.roles.includes(work.role)) return 'role';
  if (full && !lending.full) return 'full';
  if (foreign && !lending.foreign) return 'foreign';
  return null;
};
