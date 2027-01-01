import type { LinkBody } from '@orc/contracts';
import type { JobMessageName, JobRef, Jobs } from './jobs.ts';

type Body<N extends JobMessageName> = Omit<LinkBody<N>, 'jobId' | 'epoch' | 'seq'>;
interface Entry {
  send(): number;
  /** 0: not on its way yet. */
  seq: number;
  size: number;
}

/**
 * What one side says while an agent works. It is kept until the other side has confirmed it, because the connection can break at any
 * moment and the agent goes on meanwhile.
 */
export interface Outbox {
  say<N extends JobMessageName>(name: N, body: Body<N>, bytes?: Uint8Array): void;
  /** The connection is gone. Until `resume`, all of it waits. */
  pause(): void;
  /** The other side has everything before this number, and gets the rest again. */
  resume(from: number): void;
  /** Bytes that are not confirmed yet. */
  size(): number;
  isPaused(): boolean;
}

export const createOutbox = (jobs: Pick<Jobs, 'say' | 'ackedUpTo'>, ref: JobRef): Outbox => {
  let entries: Entry[] = [];
  let isPaused = false;

  const sendAll = (): void => {
    const known = jobs.ackedUpTo(ref);
    while (entries[0] && entries[0].seq > 0 && entries[0].seq <= known) entries.shift();
    if (isPaused) return;
    try {
      for (const entry of entries) if (entry.seq === 0) entry.seq = entry.send();
    } catch (error) {
      // The connection broke, or the job is over. In the first case the other side asks for the rest.
      isPaused = true;
      // What can't be sent at all would be tried for ever.
      if ((error as { code?: string }).code === 'invalid') {
        entries = entries.filter(({ seq }) => seq > 0);
        throw error;
      }
    }
  };

  return {
    say: (name, body, bytes) => {
      entries.push({ seq: 0, size: (bytes?.length ?? 0) + JSON.stringify(body).length, send: () => jobs.say(ref, name, body, bytes) });
      sendAll();
    },
    pause: () => void (isPaused = true),
    resume: from => {
      entries = entries.filter(({ seq }) => seq === 0 || seq >= from);
      for (const entry of entries) entry.seq = 0;
      isPaused = false;
      sendAll();
    },
    size: () => entries.reduce((sum, { size }) => sum + size, 0),
    isPaused: () => isPaused,
  };
};
