import {
  LINK_MAX_LOG_BYTES,
  LINK_MAX_OPEN_JOBS,
  linkMessage,
  OrcError,
  type GateStatus,
  type Id,
  type JobProblem,
  type LinkMessage,
  type Ms,
  type RemoteJobRecord,
  type Sha,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { LinkLost, type JobRef, type Jobs } from './jobs.ts';
import { refusalOf } from './rights.ts';
import type { Sessions } from './sessions.ts';
import type { Sharing } from './sharing.ts';

/** How long a helper that refused, failed or got lost gets nothing new, unless it says something new itself. */
const REST_MS: Ms = 60_000;
/** On top of the limits of the commands, for folders and logs. A helper that says nothing for that long is given up. */
const EXTRA_MS: Ms = 10 * 60_000;

/** One check for a helper. */
export interface CheckOrder {
  projectId: Id;
  taskId: Id;
  sha: Sha;
  /** The commit of the base branch that the config comes from. */
  base: Sha;
  configHash: string;
  setupMs: Ms;
  gates: readonly { name: string; timeoutMs: Ms }[];
}

/** What the helper says on the way. Each is called once, and only for what was asked for. */
export interface CheckNews {
  /** It has accepted, and from now on it is being prepared there. */
  began(): void;
  gate(name: string, status: Exclude<GateStatus, 'aborted'>, exitCode: number | null, tail: string): void;
  log(name: string, bytes: Buffer): void;
  /** The connection is gone, and until then its work still counts when it comes back. Null: it is back. */
  away(until: Ms | null): void;
}

export type CheckEnd =
  /** It had its say about all it could run. */
  | { kind: 'done' }
  /** Nothing of it has begun. */
  | { kind: 'refused' }
  | { kind: 'failed'; problem: JobProblem; note: string }
  /** It doesn't run there any more, or nobody waits for it. */
  | { kind: 'lost' }
  | { kind: 'aborted' };

/** What this computer has others check. What it means for a task is up to `merging`. */
export interface ChecksThere {
  /** Helpers with a free slot that take checks of this work now, the one with the most room first. */
  places(projectId: Id, work: { makers: readonly Id[]; isApproved: boolean }): Id[];
  /** Why a helper doesn't take one now. Null when it is only busy. */
  absence(projectId: Id, machineId: Id): 'offline' | 'off' | null;
  /** It gets nothing for a while. */
  rest(machineId: Id): void;
  /** `closing`: aborts when the app closes, and then the work isn't taken back. */
  run(order: CheckOrder, place: { machineId: Id; isForeign: boolean }, news: CheckNews, signal: AbortSignal, closing: AbortSignal): Promise<CheckEnd>;
  /** One that an earlier start of the app has given away and that may still run. */
  leftOver(asked: { taskId: Id; sha: Sha; configHash: string; gates: readonly string[] }): RemoteJobRecord | null;
  /** Goes on with it. */
  goOn(job: RemoteJobRecord, order: CheckOrder, said: ReadonlySet<string>, current: string | null, news: CheckNews, signal: AbortSignal, closing: AbortSignal): Promise<CheckEnd>;
  /** Whether a check of this task is still out there. */
  holds(taskId: Id, machineId: Id): boolean;
  cut(machineId: Id): void;
  ready(machineId: Id): void;
  /** It has said anew what it lends. */
  offered(machineId: Id): void;
  start(): void;
  /** Takes everything back: this computer no longer talks with others. */
  endAll(): void;
  /** The app closes. What runs there goes on, and is asked for at the next start. */
  stop(): void;
}

export interface ChecksThereParts {
  core: Core;
  sessions: Pick<Sessions, 'receive' | 'send' | 'state'>;
  jobs: Jobs;
  sharing: Pick<Sharing, 'sendCheck'>;
  /** For an answer to an offer. */
  answerMs: Ms;
  /** Longer than the helper goes on by itself, so that no check ever runs on both. */
  graceMs: Ms;
  onChange(machineId: Id): void;
  /** What a helper still has of everything it was given, as it says at each connection. */
  onResume(machineId: Id, jobs: LinkMessage<'resume'>['jobs']): void;
}

interface Out {
  ref: JobRef;
  order: CheckOrder;
  news: CheckNews;
  /** Null while commits are on their way. `isAway`: nobody has asked for the rest yet on this connection. */
  running: { isAway: boolean; current: string | null; said: Set<string>; logged: number } | null;
  timer: NodeJS.Timeout | undefined;
  settle(end: CheckEnd): void;
}

const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;

export const createChecksThere = ({ core, sessions, jobs, sharing, answerMs, graceMs, onChange, onResume }: ChecksThereParts): ChecksThere => {
  const { store, clock, newId, log } = core;
  const outs = new Map<string, Out>();
  /** Since when, and whether its next offer ends that. */
  const resting = new Map<Id, { since: Ms; untilOffer: boolean }>();
  /** What each one still has, as it said on this connection. */
  const present = new Map<Id, ReadonlySet<Id>>();
  let unclaimed: NodeJS.Timeout | undefined;
  let isStopped = false;

  const checksOf = (filter: { machineId?: Id; taskId?: Id } = {}): RemoteJobRecord[] => store.read.openRemoteJobs({ ...filter, direction: 'out' }).filter(({ kind }) => kind === 'check');
  const refOf = ({ machineId, id }: RemoteJobRecord): JobRef => ({ machineId, jobId: id });
  const tell = (machineId: Id, message: LinkMessage): void => {
    try {
      sessions.send(machineId, message);
    } catch {
      // It isn't there. When it comes back it says what it still has, and hears then that nobody wants it.
    }
  };
  const isResting = (machineId: Id): boolean => {
    const since = resting.get(machineId)?.since;
    return since !== undefined && Math.abs(clock() - since) < REST_MS;
  };

  /** The one way out. What the helper says afterwards counts for nothing, because the record is closed. */
  const endRecord = (ref: JobRef, state: 'done' | 'lost' | 'cancelled'): void => {
    const job = store.read.remoteJob(ref.machineId, ref.jobId);
    if (!job || job.endedAt !== null) return;
    store.tx(w => w.endRemoteJob(ref.machineId, ref.jobId, state, clock()));
    jobs.look();
    const { epoch, sentSeq } = job;
    // Everything is said, or nobody wants to hear it.
    if (state === 'done') tell(ref.machineId, linkMessage('job.gone', { jobId: ref.jobId, epoch }));
    else tell(ref.machineId, linkMessage('job.cancel', { jobId: ref.jobId, epoch, seq: sentSeq + 1 }));
    onChange(ref.machineId);
  };
  const finish = (out: Out, end: CheckEnd, state: 'done' | 'lost' | 'cancelled'): void => {
    if (!outs.delete(keyOf(out.ref))) return;
    clearTimeout(out.timer);
    // First, so that whoever reacts to the end finds the record closed.
    endRecord(out.ref, state);
    out.settle(end);
  };
  const lose = (out: Out): void => finish(out, { kind: 'lost' }, 'lost');
  const broke = (out: Out, error: unknown): void => {
    log('warn', 'A check on another computer broke off', describeError(error));
    const problem = error instanceof OrcError ? (error.details as { job?: JobProblem } | undefined)?.job : undefined;
    const note = error instanceof OrcError && error.code !== 'internal' ? error.message : 'It broke off here. The log of the app has the details';
    finish(out, { kind: 'failed', problem: problem ?? 'failed', note }, 'cancelled');
  };
  /** What fails here, such as writing to a full disk, must not leave the check without an end. */
  const attempt = (out: Out, job: () => void): void => {
    try {
      job();
    } catch (error) {
      broke(out, error);
    }
  };

  const wait = (out: Out, ms: Ms, why: string): void => {
    clearTimeout(out.timer);
    out.timer = setTimeout(() => {
      log('warn', why, { machineId: out.ref.machineId });
      lose(out);
    }, ms);
  };
  /** From now on for one step of the helper. */
  const expect = (out: Out): void => {
    const { order, running } = out;
    const gate = order.gates.find(({ name }) => name === running?.current);
    // The setup can run a second time, on the base branch.
    wait(out, EXTRA_MS + (gate?.timeoutMs ?? order.setupMs * 2), 'A helper said nothing more about a check, so it is given up');
  };
  const suspend = (out: Out): void => {
    if (!out.running || out.running.isAway) return;
    out.running.isAway = true;
    wait(out, graceMs, 'A helper did not come back in time, so its check is given up');
    const until = clock() + graceMs;
    attempt(out, () => {
      store.tx(w => w.updateRemoteJob(out.ref.machineId, out.ref.jobId, { leaseUntil: until }));
      out.news.away(until);
    });
  };
  const goOnWith = (out: Out): void => {
    const { machineId, jobId } = out.ref;
    const job = store.read.remoteJob(machineId, jobId);
    if (!out.running?.isAway || !job) return;
    out.running.isAway = false;
    expect(out);
    attempt(out, () => {
      store.tx(w => w.updateRemoteJob(machineId, jobId, { leaseUntil: null }));
      out.news.away(null);
    });
    tell(machineId, linkMessage('job.go', { jobId, epoch: job.epoch, from: job.lastSeq + 1 }));
  };

  // What helpers say ----------------------------------------------------------------

  /** Only from the one that was asked, and only while it is asked. The record was compared before. */
  const askedOf = (machineId: Id, jobId: Id): (Out & { running: object }) | null => {
    const out = outs.get(keyOf({ machineId, jobId }));
    return out?.running && !out.running.isAway ? (out as Out & { running: object }) : null;
  };
  sessions.receive('check.gate', (machineId, { jobId, gate, status, exitCode, tail, seq }) => {
    const out = askedOf(machineId, jobId);
    if (!out?.running) return 'forbidden';
    const { running, order, news } = out;
    const isNext = status === 'running' ? running.current === null && !running.said.has(gate) && order.gates.some(({ name }) => name === gate) : running.current === gate;
    if (!isNext || status === 'aborted') return 'forbidden';
    if (status === 'running') Object.assign(running, { current: gate, logged: 0 });
    else {
      running.said.add(gate);
      running.current = null;
    }
    expect(out);
    attempt(out, () => news.gate(gate, status, exitCode, tail));
    // It keeps what was not confirmed.
    if (status !== 'running') jobs.ack(out.ref, seq);
  });
  sessions.receive('check.log', (machineId, { jobId, gate }, bytes) => {
    const out = askedOf(machineId, jobId);
    if (!out?.running || !bytes || out.running.current !== gate || out.running.logged + bytes.length > LINK_MAX_LOG_BYTES) return 'forbidden';
    out.running.logged += bytes.length;
    attempt(out, () => out.news.log(gate, bytes));
  });
  sessions.receive('check.done', (machineId, { jobId, failure }) => {
    const out = askedOf(machineId, jobId);
    if (!out) return 'forbidden';
    if (failure === null) finish(out, { kind: 'done' }, 'done');
    else if (failure.problem === 'stopped') lose(out);
    else finish(out, { kind: 'failed', ...failure }, 'done');
  });
  jobs.onGone(ref => {
    const out = outs.get(keyOf(ref));
    if (out) return lose(out);
    if (checksOf({ machineId: ref.machineId }).some(({ id }) => id === ref.jobId)) endRecord(ref, 'lost');
  });
  sessions.receive('resume', (machineId, { jobs: listed }) => {
    const has = new Set(listed.map(({ jobId }) => jobId));
    present.set(machineId, has);
    for (const { jobId, epoch } of listed) {
      const job = store.read.remoteJob(machineId, jobId);
      if (job?.direction !== 'out' || job.endedAt !== null) tell(machineId, linkMessage('job.gone', { jobId, epoch }));
    }
    for (const job of checksOf({ machineId })) {
      const out = outs.get(keyOf(refOf(job)));
      if (has.has(job.id)) {
        if (out) goOnWith(out);
      } else if (!out) endRecord(refOf(job), 'lost');
      // One whose commits are still on their way begins again by itself, or fails there.
      else if (out.running) lose(out);
    }
    onResume(machineId, listed);
  });

  // Giving work away -----------------------------------------------------------------

  const begin = (ref: JobRef, order: CheckOrder, news: CheckNews, running: Out['running'], signal: AbortSignal, closing: AbortSignal): { out: Out; ended: Promise<CheckEnd> } => {
    const { promise, resolve } = Promise.withResolvers<CheckEnd>();
    const onAbort = (): void => {
      // The app closes: a helper that is at work goes on, and what it says until the end is still stored.
      if (closing.aborted && out.running) resolve({ kind: 'aborted' });
      else finish(out, { kind: 'aborted' }, 'cancelled');
    };
    const out: Out = {
      ref,
      order,
      news,
      running,
      timer: undefined,
      settle: end => {
        signal.removeEventListener('abort', onAbort);
        resolve(end);
      },
    };
    outs.set(keyOf(ref), out);
    signal.addEventListener('abort', onAbort, { once: true });
    // Ended by somebody else: unlinked, no longer shared, or the project is gone.
    jobs.onOver(ref, () => lose(out));
    return { out, ended: promise };
  };

  const places: ChecksThere['places'] = (projectId, { makers, isApproved }) => {
    const { read } = store;
    if (isStopped) return [];
    return read
      .projectHelpers(projectId)
      .flatMap(({ machineId }) => {
        const offer = read.machine(machineId)?.offer;
        if (!offer || sessions.state(machineId) !== 'connected' || isResting(machineId)) return [];
        if (refusalOf(offer, { work: { kind: 'check' }, full: false, foreign: !isApproved && makers.some(maker => maker !== machineId) })) return [];
        const own = read.openRemoteJobs({ machineId, direction: 'out' }).length;
        const free = Math.min(offer.free, offer.slots - own, LINK_MAX_OPEN_JOBS - own);
        return free > 0 ? [{ machineId, free }] : [];
      })
      .toSorted((a, b) => b.free - a.free || (a.machineId < b.machineId ? -1 : 1))
      .map(({ machineId }) => machineId);
  };

  return {
    places,
    absence: (projectId, machineId) => {
      if (sessions.state(machineId) !== 'connected') return 'offline';
      const offer = store.read.machine(machineId)?.offer;
      const isShared = store.read.projectHelpers(projectId).some(helper => helper.machineId === machineId);
      return !isShared || !offer || offer.mode === 'off' ? 'off' : null;
    },
    rest: machineId => void resting.set(machineId, { since: clock(), untilOffer: false }),

    run: async (order, { machineId, isForeign }, news, signal, closing) => {
      if (signal.aborted) return { kind: 'aborted' };
      const { projectId, taskId, sha, base, configHash } = order;
      const gates = order.gates.map(({ name }) => name);
      const ref = { machineId, jobId: newId() };
      const epoch = Math.max(1, store.read.task(taskId)?.runEpoch ?? 1);
      store.tx(w => w.createRemoteJob({ machineId, id: ref.jobId, direction: 'out', projectId, taskId, kind: 'check', epoch, createdAt: clock(), isForeign, asked: { sha, configHash, gates } }));
      const { out, ended } = begin(ref, order, news, null, signal, closing);
      onChange(machineId);
      const give = async (): Promise<void> => {
        const mainEpoch = store.read.project(projectId)?.mainEpoch ?? 1;
        const answer = await jobs.during(ref, ['job.accepted', 'job.refused'], signal, async talk => {
          talk.say('job.offer', { projectId, mainEpoch, work: { kind: 'check' }, foreign: isForeign, full: false });
          return (await talk.next(answerMs)).message;
        });
        if (answer.t === 'job.refused') {
          log('info', `A helper refused a check: ${answer.why}`, { machineId });
          resting.set(machineId, { since: clock(), untilOffer: true });
          return finish(out, { kind: 'refused' }, 'cancelled');
        }
        news.began();
        await sharing.sendCheck(ref, { base, head: sha === base ? null : sha }, signal);
        if (!outs.has(keyOf(ref))) return;
        // Before it is said: one that may have begun must never be forgotten.
        store.tx(w => w.updateRemoteJob(machineId, ref.jobId, { state: 'running' }));
        out.running = { isAway: false, current: null, said: new Set(), logged: 0 };
        expect(out);
        jobs.say(ref, 'check.run', { sha, base, configHash, gates });
      };
      give().catch((error: unknown) => {
        const isLost = error instanceof LinkLost || (error instanceof OrcError && (error.code === 'stale' || (error.details as { reason?: string } | undefined)?.reason === 'gone'));
        // `check.run` didn't get through. Once it is back, it says whether it has anything.
        if (isLost && out.running) suspend(out);
        else if (isLost) lose(out);
        else broke(out, error);
      });
      return ended;
    },

    leftOver: ({ taskId, sha, configHash, gates }) => {
      const open = checksOf({ taskId }).filter(job => !outs.has(keyOf(refOf(job))));
      const found = open.find(({ state, asked }) => state === 'running' && asked?.sha === sha && asked.configHash === configHash && asked.gates.join() === gates.join()) ?? null;
      // About another commit by now, or about gates that no longer count from a helper.
      for (const job of open) if (job !== found) endRecord(refOf(job), 'cancelled');
      return found;
    },
    goOn: async (job, order, said, current, news, signal, closing) => {
      const ref = refOf(job);
      if (signal.aborted) return { kind: 'aborted' };
      const { out, ended } = begin(ref, order, news, { isAway: false, current, said: new Set(said), logged: 0 }, signal, closing);
      suspend(out);
      const has = present.get(ref.machineId);
      if (has?.has(ref.jobId)) goOnWith(out);
      else if (has) lose(out);
      return ended;
    },
    holds: (taskId, machineId) => checksOf({ taskId, machineId }).length > 0,

    cut: machineId => {
      present.delete(machineId);
      for (const out of [...outs.values()]) if (out.ref.machineId === machineId) suspend(out);
    },
    ready: machineId => void resting.delete(machineId),
    offered: machineId => {
      if (resting.get(machineId)?.untilOffer) resting.delete(machineId);
    },
    start: () => {
      const { read } = store;
      for (const job of checksOf()) {
        const task = job.taskId === null ? null : read.task(job.taskId);
        const isWanted = read.settings().machine.link && job.state === 'running' && task?.state === 'verifying' && task.headSha === job.asked?.sha;
        if (!isWanted) endRecord(refOf(job), 'cancelled');
      }
      // Their tasks can be held, and then nobody asks for the result.
      unclaimed = setTimeout(() => {
        for (const job of checksOf()) if (!outs.has(keyOf(refOf(job)))) endRecord(refOf(job), 'lost');
      }, graceMs);
      unclaimed.unref();
    },
    endAll: () => {
      for (const out of [...outs.values()]) lose(out);
      for (const job of checksOf()) endRecord(refOf(job), 'cancelled');
    },
    stop: () => {
      isStopped = true;
      clearTimeout(unclaimed);
      for (const { timer } of outs.values()) clearTimeout(timer);
      outs.clear();
    },
  };
};
