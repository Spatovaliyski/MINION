import { linkMessage, OrcError, type Id, type LinkBody, type LinkMessage, type LinkMessageName, type Ms, type RemoteJobRecord } from '@orc/contracts';
import type { Core } from '../core.ts';
import { isDecidedHere } from '../emit.ts';
import type { Receiver, Sessions } from './sessions.ts';

/** Both together, always: an id alone could be the job of another computer. */
export interface JobRef {
  machineId: Id;
  jobId: Id;
}

export type JobMessageName = { [N in LinkMessageName]: LinkBody<N> extends { jobId: Id; epoch: number; seq: number } ? N : never }[LinkMessageName];
type JobBody<N extends JobMessageName> = Omit<LinkBody<N>, 'jobId' | 'epoch' | 'seq'>;
export type JobMessage<N extends JobMessageName = JobMessageName> = LinkMessage<N>;

/** The connection broke, or a new one took its place. Nothing was decided, so the same work can begin again. */
export class LinkLost extends OrcError {
  constructor() {
    super('unavailable', 'The connection to the other computer broke off');
  }
}
const isOver = () => new OrcError('stale', 'This work is no longer wanted');

export interface Heard {
  message: JobMessage;
  bytes: Buffer | null;
}

/** One exchange about a job. It lives on one connection, and ends with it or with the job. */
export interface Talk {
  readonly job: RemoteJobRecord;
  /** Aborts as soon as nobody may go on with this, with the reason. */
  readonly signal: AbortSignal;
  /** Returns the number of the message. */
  say<N extends JobMessageName>(name: N, body: JobBody<N>, bytes?: Uint8Array): number;
  next(timeoutMs: Ms): Promise<Heard>;
  hasNews(): boolean;
  /** Until the other side has dealt with everything up to this number, or has something to say. */
  acked(seq: number, timeoutMs: Ms): Promise<void>;
  ack(seq: number): void;
}

/** So many pieces may be on their way at once. Who sends waits for an `ack` then, so neither side piles them up in memory. */
export const PIECES_ON_THE_WAY = 16;
/** With what goes before and after the pieces. */
const MAX_UNREAD = PIECES_ON_THE_WAY + 4;
/** How many numbers are written down in advance, so that the disk isn't asked for each piece. After a restart some are left out. */
const NUMBERS_AHEAD = 64;

/** Handled here for everybody: answers go to the exchange that waits for them. */
const ANSWERS = [
  'job.accepted', 'job.refused',
  'sync.have', 'sync.ready', 'sync.failed', 'pack.begin', 'pack.chunk', 'pack.end', 'prepare.done', 'prepare.failed', 'commit.done', 'commit.failed',
] as const satisfies readonly JobMessageName[];

export interface Jobs {
  /** Runs `work` as one exchange. Only messages named in `hears` get through, and only while it runs. */
  during<T>(ref: JobRef, hears: readonly JobMessageName[], signal: AbortSignal | undefined, work: (talk: Talk) => Promise<T>): Promise<T>;
  /** Does it again from the start when only the connection broke and it is back in time. */
  lasting<T>(ref: JobRef, signal: AbortSignal | undefined, graceMs: Ms, attempt: () => Promise<T>): Promise<T>;
  /** Outside of an exchange. Throws like `Talk`. */
  say<N extends JobMessageName>(ref: JobRef, name: N, body: JobBody<N>, bytes?: Uint8Array): number;
  ack(ref: JobRef, seq: number): void;
  /** Up to here the other side has dealt with what this one said. */
  ackedUpTo(ref: JobRef): number;
  /** Calls it once, when the job has ended for whatever reason. */
  onOver(ref: JobRef, ...callbacks: (() => void)[]): void;
  /** Calls it each time the other side says that it has no such job any more, or never had. */
  onGone(callback: (ref: JobRef) => void): void;
  /** Something changed that can end a job. Called with each event, and by whoever ends one without an event. */
  look(): void;
  /** The connection to this computer is gone or another one. */
  cut(machineId: Id): void;
  /** Nothing begins again after this. */
  stop(): void;
}

interface OpenTalk {
  ref: JobRef;
  hears: readonly JobMessageName[];
  take(heard: Heard): 'forbidden' | void;
  abort(reason: unknown): void;
  wake(): void;
}

const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;

export const createJobs = ({ store }: Pick<Core, 'store'>, sessions: Pick<Sessions, 'state' | 'send' | 'receive'>): Jobs => {
  const talks = new Map<string, Set<OpenTalk>>();
  const numbers = new Map<string, { at: number; upTo: number }>();
  const acks = new Map<string, number>();
  const overs = new Map<string, { ref: JobRef; callbacks: (() => void)[] }>();
  /** What was on its way when an exchange broke off. The other side can't know that yet, so it is dropped without a word. */
  const leftovers = new Map<string, { count: number; hears: readonly JobMessageName[] }>();
  const returns = new Set<() => void>();
  const goneCallbacks: ((ref: JobRef) => void)[] = [];
  let isStopped = false;

  const isConnected = (machineId: Id): boolean => sessions.state(machineId) === 'connected';
  /** The job, as long as its work still counts. Null otherwise. */
  const current = ({ machineId, jobId }: JobRef): RemoteJobRecord | null => {
    const { read } = store;
    const job = read.remoteJob(machineId, jobId);
    if (!job || job.endedAt !== null || read.machine(machineId)?.revokedAt !== null) return null;
    if (job.direction === 'in') return read.projectCopies(machineId).some(({ projectId }) => projectId === job.projectId) ? job : null;
    if (read.project(job.projectId)?.archivedAt !== null || !isDecidedHere(read, job.projectId) || !read.sharedProjects(machineId).includes(job.projectId)) return null;
    if (job.taskId === null || job.kind === 'check') return job;
    const task = read.task(job.taskId);
    // Also in review: from then on its branch is what was approved, or not.
    return task?.state === 'running' && task.machineId === machineId && task.runEpoch === job.epoch ? job : null;
  };
  const need = (ref: JobRef): RemoteJobRecord => {
    const job = current(ref);
    if (!job) throw isOver();
    return job;
  };

  const onOver: Jobs['onOver'] = (ref, ...callbacks) => {
    const key = keyOf(ref);
    const known = overs.get(key) ?? { ref, callbacks: [] };
    known.callbacks.push(...callbacks);
    overs.set(key, known);
  };

  const say: Jobs['say'] = (ref, name, body, bytes) => {
    const job = need(ref);
    const key = keyOf(ref);
    onOver(ref);
    if (isStopped || !isConnected(ref.machineId)) throw new LinkLost();
    const number = numbers.get(key) ?? { at: job.sentSeq, upTo: job.sentSeq };
    if (number.at >= number.upTo) {
      number.upTo = number.at + NUMBERS_AHEAD;
      store.tx(w => w.updateRemoteJob(ref.machineId, ref.jobId, { sentSeq: number.upTo }));
    }
    number.at++;
    numbers.set(key, number);
    // The compiler can't see that the three fields make the body whole again.
    const whole = { ...body, jobId: ref.jobId, epoch: job.epoch, seq: number.at } as unknown as LinkBody<typeof name>;
    sessions.send(ref.machineId, linkMessage(name, whole) as LinkMessage, bytes);
    return number.at;
  };
  /** Carries the number of the other side and uses up none of this one. */
  const ack: Jobs['ack'] = (ref, seq) => {
    const job = current(ref);
    if (job && isConnected(ref.machineId)) sessions.send(ref.machineId, linkMessage('ack', { jobId: ref.jobId, epoch: job.epoch, seq }));
  };

  const during: Jobs['during'] = async (ref, hears, outer, work) => {
    const job = need(ref);
    if (isStopped || !isConnected(ref.machineId)) throw new LinkLost();
    const key = keyOf(ref);
    onOver(ref);
    const controller = new AbortController();
    const { signal } = controller;
    const unread: Heard[] = [];
    const waiting = new Set<() => void>();
    const wake = (): void => [...waiting].forEach(look => look());
    const abort = (reason: unknown): void => controller.abort(reason);
    const until = (isReady: () => boolean, timeoutMs: Ms): Promise<void> =>
      new Promise((resolve, reject) => {
        const end = (settle: () => void): void => {
          clearTimeout(timer);
          waiting.delete(look);
          settle();
        };
        const look = (): void => {
          if (signal.aborted) end(() => reject(signal.reason));
          else if (isReady()) end(resolve);
        };
        const timer = setTimeout(() => end(() => reject(new OrcError('unavailable', 'The other computer did not answer in time'))), timeoutMs);
        waiting.add(look);
        look();
      });
    signal.addEventListener('abort', wake, { once: true });
    const onOuter = (): void => abort(outer?.reason);
    outer?.addEventListener('abort', onOuter, { once: true });
    if (outer?.aborted) onOuter();

    const open: OpenTalk = {
      ref,
      hears,
      wake,
      abort,
      take: heard => {
        if (unread.length >= MAX_UNREAD) {
          abort(new OrcError('rule_broken', 'The other computer sent more than was asked for', { reason: 'damaged' }));
          return 'forbidden';
        }
        unread.push(heard);
        wake();
      },
    };
    const talk: Talk = {
      job,
      signal,
      say: (name, body, bytes) => {
        signal.throwIfAborted();
        return say(ref, name, body, bytes);
      },
      next: async timeoutMs => {
        await until(() => unread.length > 0, timeoutMs);
        return unread.shift()!;
      },
      hasNews: () => unread.length > 0,
      acked: (seq, timeoutMs) => until(() => (acks.get(key) ?? 0) >= seq || unread.length > 0, timeoutMs),
      ack: seq => ack(ref, seq),
    };
    const all = talks.get(key) ?? new Set();
    talks.set(key, all.add(open));
    leftovers.delete(key);
    try {
      signal.throwIfAborted();
      return await work(talk);
    } catch (error) {
      leftovers.set(key, { count: MAX_UNREAD, hears });
      // Whatever a program said when it was stopped, this is why.
      throw signal.aborted ? signal.reason : error;
    } finally {
      outer?.removeEventListener('abort', onOuter);
      all.delete(open);
      if (all.size === 0) talks.delete(key);
      abort(isOver());
    }
  };

  const hear: Receiver<(typeof ANSWERS)[number]> = (machineId, message, bytes) => {
    const key = keyOf({ machineId, jobId: message.jobId });
    const talk = [...(talks.get(key) ?? [])].find(({ hears }) => hears.includes(message.t));
    if (talk) return talk.take({ message, bytes });
    const left = leftovers.get(key);
    if (!left?.hears.includes(message.t) || left.count-- <= 0) return 'forbidden';
  };
  for (const name of ANSWERS) sessions.receive(name, hear as Receiver<typeof name>);
  // It has lost the job, for example by turning lending off. What that means for the job is up to whoever gave it away.
  sessions.receive('job.gone', (machineId, { jobId }) => {
    for (const talk of talks.get(keyOf({ machineId, jobId })) ?? []) talk.abort(new OrcError('unavailable', 'The other computer no longer has this work', { reason: 'gone' }));
    for (const callback of goneCallbacks) callback({ machineId, jobId });
  });
  sessions.receive('ack', (machineId, { jobId, seq }) => {
    const key = keyOf({ machineId, jobId });
    acks.set(key, Math.max(acks.get(key) ?? 0, seq));
    for (const talk of talks.get(key) ?? []) talk.wake();
  });

  const look = (): void => {
    for (const all of [...talks.values()]) for (const talk of [...all]) if (!current(talk.ref)) talk.abort(isOver());
    for (const [key, { ref, callbacks }] of [...overs]) {
      const job = store.read.remoteJob(ref.machineId, ref.jobId);
      if (job && job.endedAt === null) continue;
      for (const map of [overs, numbers, acks, leftovers]) map.delete(key);
      callbacks.forEach(callback => callback());
    }
    returns.forEach(wake => wake());
  };
  /** Resolves when that computer is there again. */
  const back = (ref: JobRef, signal: AbortSignal | undefined, graceMs: Ms): Promise<void> =>
    new Promise((resolve, reject) => {
      const end = (settle: () => void): void => {
        clearTimeout(timer);
        returns.delete(wake);
        signal?.removeEventListener('abort', wake);
        settle();
      };
      const wake = (): void => {
        if (signal?.aborted) end(() => reject(signal.reason));
        else if (isStopped) end(() => reject(new LinkLost()));
        else if (!current(ref)) end(() => reject(isOver()));
        else if (isConnected(ref.machineId)) end(resolve);
      };
      const timer = setTimeout(() => end(() => reject(new LinkLost())), graceMs);
      returns.add(wake);
      signal?.addEventListener('abort', wake);
      wake();
    });

  return {
    during,
    say,
    ack,
    ackedUpTo: ref => acks.get(keyOf(ref)) ?? 0,
    onOver,
    onGone: callback => void goneCallbacks.push(callback),
    look,
    lasting: async (ref, signal, graceMs, attempt) => {
      for (;;) {
        try {
          return await attempt();
        } catch (error) {
          if (!(error instanceof LinkLost) || isStopped) throw error;
          await back(ref, signal, graceMs);
        }
      }
    },
    cut: machineId => {
      for (const all of [...talks.values()]) for (const talk of [...all]) if (talk.ref.machineId === machineId) talk.abort(new LinkLost());
      for (const key of [...leftovers.keys()]) if (key.startsWith(`${machineId}/`)) leftovers.delete(key);
      returns.forEach(wake => wake());
    },
    stop: () => {
      isStopped = true;
      for (const all of [...talks.values()]) for (const talk of [...all]) talk.abort(new LinkLost());
      returns.forEach(wake => wake());
    },
  };
};
