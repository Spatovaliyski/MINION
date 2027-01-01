import {
  LINK_MAX_BINARY_BYTES,
  linkMessage,
  OrcError,
  SOCKET_PING_MS,
  SOCKET_SILENCE_MS,
  type Id,
  type LinkMessage,
  type LinkMessageName,
  type MachineRecord,
  type Ms,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { openChannel, type Channel } from './channel.ts';
import type { Door } from './door.ts';
import { judge, LINKED_SIDES, refusalOf } from './rights.ts';

/** What tests make shorter. */
export interface LinkTiming {
  pingMs: Ms;
  silenceMs: Ms;
  /** For the first message of a connection. */
  greetingMs: Ms;
  dialMs: Ms;
  /** Before the first new try, and doubled for each that follows. */
  retryMs: Ms;
  maxRetryMs: Ms;
  /** For a connection to show that it is still alive, when a second one has come up. */
  proofOfLifeMs: Ms;
  /** From one computer in a minute, see `isPiece`. */
  maxMessages: number;
  /** As that, for the events of agents. Kept apart, so that one who talks a lot doesn't use up what the work itself needs. */
  maxEvents: number;
}
export const LINK_TIMING: LinkTiming = {
  pingMs: SOCKET_PING_MS,
  silenceMs: SOCKET_SILENCE_MS,
  greetingMs: 10_000,
  dialMs: 10_000,
  retryMs: 1000,
  maxRetryMs: 30_000,
  proofOfLifeMs: 5000,
  /**
   * Counted for the busiest minute there can be: LINK_MAX_OPEN_JOBS jobs that all begin and end in it, with about 15 messages each for
   * commits, folder and work, and 21 for its checks, are about 600. Each gate of a check adds one for the rest of its log. What both say of themselves, pings and a few dozen copies to forget stay
   * below 150. This leaves more than half as much again. At the most, each one costs a write to the disk, and 20 in a second leave time for everybody else.
   */
  maxMessages: 1200,
  /**
   * LINK_MAX_OPEN_JOBS agents that all write at once: a helper sends their text four times in a second and everything else as it comes, about
   * 5 in a second each. Text is stored in groups, and none of these messages is written down by its number.
   */
  maxEvents: 6000,
};
const BUDGET_WINDOW_MS = 60_000;
/** What another computer says of itself ends up in the database and in events, so it can't say it all the time. */
const MAX_NEWS = 30;
const NEWS_WINDOW_MS = 60_000;
const MAX_ADDRESSES = 20;

/** There can be many of these. After a crash the exchange begins again or the turn is over, so their numbers need not survive one. */
const UNWRITTEN: ReadonlySet<LinkMessageName> = new Set<LinkMessageName>(['pack.chunk', 'prepare.file', 'turn.event', 'turn.picture']);

type Hello = LinkMessage<'hello'>;

interface Session {
  machineId: Id;
  channel: Channel;
  /** Null until it has greeted. */
  hello: Hello | null;
  isSameVersion: boolean;
  heardAt: number;
  pings: number;
  pongs: number;
  /** The last number that it confirmed, for each job. */
  confirmed: Map<Id, number>;
  news: number[];
  timers: NodeJS.Timeout[];
}

/** Answers `forbidden` for what nobody asked for. */
export type Receiver<N extends LinkMessageName = LinkMessageName> = (from: Id, message: LinkMessage<N>, bytes: Buffer | null) => 'forbidden' | void;

export interface SessionParts {
  core: Pick<Core, 'store' | 'clock' | 'log'>;
  dial: Door['dial'];
  /** Null while there is no key, and then nothing is linked either. */
  ownId(): Id | null;
  version: string;
  /** For the computer with this key. */
  hello(pin: string): Hello;
  timing: LinkTiming;
  /** Of the events: it came, went, or said something new about itself. */
  onChange(machineId: Id): void;
  /** It is connected and runs the same version. */
  onReady(machineId: Id): void;
  /** It has ended the link. */
  onUnlink(machineId: Id): void;
  /** Two computers use its key at the same time. */
  onCopied(machineId: Id): void;
  /** Somebody with a known key wants to be paired anew. */
  onCommit(channel: Channel, commit: LinkMessage<'pair.commit'>): void;
  isPairing(): boolean;
}

export interface Sessions {
  /** Keeps trying to reach every linked computer until `stop`. */
  start(): void;
  stop(): Promise<void>;
  /** A connection whose key belongs to this linked computer. `hello`: when it has greeted already, while pairing. */
  take(machineId: Id, channel: Channel, greeting?: { hello: Hello; hasGreeted: boolean }): void;
  state(machineId: Id): 'connected' | 'version_mismatch' | 'offline';
  /** The number of the last message about this job that was handled. */
  lastHeard(machineId: Id, jobId: Id): number;
  /** Throws `unavailable` with a readable reason when it isn't there. */
  send(machineId: Id, message: LinkMessage, bytes?: Uint8Array): void;
  /** For a sender of thousands of pieces that nobody confirms: resolves when the network has taken most of them, or the connection is gone. */
  drained(machineId: Id): Promise<void>;
  /** The one that handles this kind of message. */
  receive<N extends LinkMessageName>(name: N, receiver: Receiver<N>): void;
  /** Ends its connections at once, with these last words. Resolves when they are gone. */
  cut(machineId: Id, last: LinkMessage): Promise<void>;
}

export const mismatchText = (name: string, there: string, here: string): string => `Both computers need the same version of MINION: "${name}" has ${there}, this one has ${here}`;

/** The connections to linked computers: one for each, opened by whichever side gets through. */
export const createSessions = (parts: SessionParts): Sessions => {
  const { core, dial, ownId, version, timing } = parts;
  const { store, clock, log } = core;
  const active = new Map<Id, Session>();
  /** Those that haven't greeted yet, or wait for what becomes of the one before. */
  const arriving = new Set<Session>();
  const searches = new Map<Id, { tries: number; timer: NodeJS.Timeout | null }>();
  const receivers = new Map<LinkMessageName, Receiver>();
  /** The number of the last piece of a job. Only in memory, because a pack has thousands of them and each write waits for the disk. */
  const pieces = new Map<string, number>();
  /** Of a computer and not of its connection, or it could connect again and go on. */
  const budgets = new Map<Id, { since: number; count: number; events: number }>();
  let isRunning = false;

  const linked = (id: Id): MachineRecord | null => {
    const machine = store.read.machine(id);
    return machine && machine.revokedAt === null ? machine : null;
  };
  const release = (session: Session): void => {
    session.timers.forEach(clearTimeout);
    session.timers = [];
    arriving.delete(session);
  };

  // Finding each other ------------------------------------------------------

  const stopLooking = (id: Id): void => {
    const search = searches.get(id);
    if (search?.timer) clearTimeout(search.timer);
    searches.delete(id);
  };
  /** Also one that is about to greet: a second connection would only take its place. */
  const isHere = (id: Id): boolean => active.has(id) || [...arriving].some(({ machineId }) => machineId === id);
  const look = (id: Id): void => {
    if (!isRunning || isHere(id) || searches.get(id)?.timer) return;
    const search = searches.get(id) ?? { tries: 0, timer: null };
    searches.set(id, search);
    const wait = Math.min(timing.maxRetryMs, timing.retryMs * 2 ** Math.min(search.tries, 10));
    search.timer = setTimeout(async () => {
      const isWanted = () => isRunning && searches.get(id) === search && !isHere(id) && linked(id) !== null;
      if (isWanted()) await call(id, isWanted).catch(error => log('warn', 'Connecting to a linked computer failed', describeError(error)));
      search.timer = null;
      search.tries++;
      if (isWanted()) look(id);
      else if (searches.get(id) === search) searches.delete(id);
    }, wait);
  };
  const call = async (id: Id, isWanted: () => boolean): Promise<void> => {
    for (const address of linked(id)?.addresses ?? []) {
      let reached: Awaited<ReturnType<Door['dial']>>;
      try {
        reached = await dial(address, timing.dialMs);
      } catch {
        // Switched off or away, which is normal.
        if (!isWanted()) return;
        continue;
      }
      const { socket, peer } = reached;
      // The address belongs to another computer now, or somebody pretends.
      if (!isWanted() || peer.pin !== linked(id)?.pin) {
        socket.destroy();
        if (!isWanted()) return;
        continue;
      }
      return take(id, openChannel(socket, peer, log));
    }
  };

  // Coming and going --------------------------------------------------------

  const gone = (session: Session): void => {
    release(session);
    const { machineId } = session;
    if (active.get(machineId) === session) {
      active.delete(machineId);
      if (linked(machineId)) {
        store.tx(w => w.updateMachine(machineId, { lastSeenAt: clock() }));
        parts.onChange(machineId);
      }
    }
    look(machineId);
  };
  const drop = (session: Session, last?: LinkMessage): Promise<void> => {
    release(session);
    return session.channel.close(last);
  };

  const listen = (session: Session): void =>
    session.channel.listen({
      sides: session.hello === null && parts.isPairing() ? [...LINKED_SIDES, 'pair_types'] : LINKED_SIDES,
      isSameVersion: session.isSameVersion,
      onMessage: (message, bytes) => hear(session, message, bytes),
      onClose: () => gone(session),
    });

  const save = (session: Session, hello: Hello): void => {
    const { machineId, channel } = session;
    const { name, system, version: theirs, addresses } = hello;
    const before = linked(machineId);
    if (!before) return;
    // What has just worked comes first.
    const all = [...new Set([...(channel.peer.dialled === null ? [] : [channel.peer.dialled]), ...addresses])].slice(0, MAX_ADDRESSES);
    store.tx(w => w.updateMachine(machineId, { name, system, version: theirs, addresses: all, lastSeenAt: clock() }));
    session.hello = hello;
    session.isSameVersion = theirs === version;
    listen(session);
    if (!session.isSameVersion) log('warn', mismatchText(name, theirs, version));
  };

  const budgetOf = (id: Id): { since: number; count: number; events: number } => {
    const now = performance.now();
    const known = budgets.get(id);
    if (known && now - known.since < BUDGET_WINDOW_MS) return known;
    const fresh = { since: now, count: 0, events: 0 };
    budgets.set(id, fresh);
    return fresh;
  };
  const hasUsedUp = (id: Id): boolean => {
    const { count, events } = budgetOf(id);
    return count > timing.maxMessages || events > timing.maxEvents;
  };
  /** Counts one message. False when it was one too many, and then the connection is over. */
  const spend = (session: Session, what: 'count' | 'events' = 'count'): boolean => {
    const { machineId, channel } = session;
    budgetOf(machineId)[what]++;
    if (!hasUsedUp(machineId)) return true;
    log('warn', `Ended the connection to ${channel.peer.ip}: it sent more than ${what === 'count' ? timing.maxMessages : timing.maxEvents} messages in a minute`);
    void drop(session, linkMessage('error', { code: 'busy' }));
    gone(session);
    return false;
  };

  const activate = (session: Session, hello: Hello): void => {
    const { machineId, channel } = session;
    const before = active.get(machineId);
    release(session);
    active.set(machineId, session);
    if (before) void drop(before);
    stopLooking(machineId);
    session.heardAt = performance.now();
    save(session, hello);
    const beat = setInterval(() => {
      if (performance.now() - session.heardAt > timing.silenceMs) {
        void drop(session);
        gone(session);
        return;
      }
      // Another version understands nothing but the greeting.
      if (session.isSameVersion) {
        session.pings++;
        channel.send(linkMessage('ping', {}));
      } else channel.send(parts.hello(channel.peer.pin));
    }, timing.pingMs);
    session.timers.push(beat);
    if (!session.isSameVersion) channel.send(linkMessage('error', { code: 'version' }));
    parts.onChange(machineId);
    if (session.isSameVersion) parts.onReady(machineId);
  };

  /** Both sides see the same two connections and have to keep the same one. */
  const isPreferred = ({ machineId, channel }: Session): boolean => (channel.peer.dialled !== null) === ((ownId() ?? '') < machineId);

  const greet = (session: Session, hello: Hello): void => {
    const { machineId } = session;
    const old = active.get(machineId);
    if (!old?.hello) return activate(session, hello);
    if (old.hello.instance === hello.instance) {
      const isNewer = isPreferred(session) || !isPreferred(old) || performance.now() - old.heardAt > timing.pingMs * 1.5;
      if (isNewer) activate(session, hello);
      else void drop(session);
      return;
    }
    // The same key, but not the same program. Either it was started again and the old connection is only a leftover, or two have the key.
    if (!old.isSameVersion) return activate(session, hello);
    if ([...arriving].some(other => other !== session && other.machineId === machineId && other.hello !== null)) return void drop(session);
    session.hello = hello;
    session.channel.pause();
    const wanted = ++old.pings;
    old.channel.send(linkMessage('ping', {}));
    session.timers.forEach(clearTimeout);
    session.timers = [
      setTimeout(() => {
        const isAlive = active.get(machineId) === old && old.pongs >= wanted;
        if (!isAlive || !session.channel.isOpen()) {
          session.channel.resume();
          if (session.channel.isOpen()) activate(session, hello);
          return;
        }
        log('warn', `Someone may have copied the key of "${hello.name}": two computers use it at once. Both were cut off`);
        void drop(session, linkMessage('unlink', {}));
        parts.onCopied(machineId);
      }, timing.proofOfLifeMs),
    ];
  };

  const take: Sessions['take'] = (machineId, channel, greeting) => {
    if (!isRunning) return void channel.close();
    if (greeting) budgets.delete(machineId);
    // Without a line in the log: it can come back as often as it likes.
    else if (hasUsedUp(machineId)) return void channel.close(linkMessage('error', { code: 'busy' }));
    const session: Session = { machineId, channel, hello: null, isSameVersion: false, heardAt: performance.now(), pings: 0, pongs: 0, confirmed: new Map(), news: [], timers: [] };
    arriving.add(session);
    if (!greeting?.hasGreeted) channel.send(parts.hello(channel.peer.pin));
    if (greeting) return greet(session, greeting.hello);
    session.timers.push(
      setTimeout(() => {
        void drop(session);
        look(machineId);
      }, timing.greetingMs),
    );
    listen(session);
  };

  // What they say -----------------------------------------------------------

  const isTooMuch = (session: Session): boolean => {
    const now = performance.now();
    session.news = [...session.news.filter(at => at > now - NEWS_WINDOW_MS), now];
    return session.news.length > MAX_NEWS;
  };

  /** Whole pieces of packs and files, and what confirms some. There are thousands of them, and each has its own window in `jobs.ts` and `helping.ts`. */
  const isPiece = (message: LinkMessage): boolean =>
    message.t === 'ack' ||
    // Small ones would be a way to send any number of them. A file ends with one, and there can't be many files.
    (message.t === 'pack.chunk' && message.bytes === LINK_MAX_BINARY_BYTES) ||
    // Each turn has only so many bytes for pictures, see `tasksThere.ts` and `tasksHere.ts`.
    ((message.t === 'turn.picture' || message.t === 'turn.image') && message.bytes === LINK_MAX_BINARY_BYTES) ||
    // `checksThere.ts` takes only so many bytes of each gate.
    (message.t === 'check.log' && message.bytes === LINK_MAX_BINARY_BYTES) ||
    (message.t === 'prepare.file' && (message.isLast || message.bytes === LINK_MAX_BINARY_BYTES)) ||
    // `arriving.ts` takes only what was announced, and each file once.
    (message.t === 'handover.chunk' && (message.isLast || message.bytes === LINK_MAX_BINARY_BYTES) && store.read.handover(message.handoverId)?.state === 'copying');

  const hear = (session: Session, message: LinkMessage, bytes: Buffer | null): void => {
    const { machineId, channel } = session;
    // Read again for each message: unlinking counts at once, wherever it happened.
    if (!linked(machineId)) return void drop(session);
    if (!isPiece(message) && !spend(session, message.t === 'turn.event' ? 'events' : 'count')) return;
    session.heardAt = performance.now();
    switch (message.t) {
      case 'unlink':
        void drop(session);
        return parts.onUnlink(machineId);
      case 'error':
        // Never answered, and not more lines than the log is worth.
        if (!isTooMuch(session)) log('warn', 'A linked computer did not accept a message', { machineId, code: message.code });
        return;
      case 'pair.commit':
        release(session);
        return parts.onCommit(channel, message);
      case 'hello': {
        if (active.get(machineId) !== session) return greet(session, message);
        const { version: theirs, name, system, addresses, instance } = session.hello!;
        if (JSON.stringify([theirs, name, system, addresses, instance]) === JSON.stringify([message.version, message.name, message.system, message.addresses, message.instance])) return;
        // Neither changes while a program runs.
        if (message.version !== theirs || message.instance !== instance) return channel.refuse('forbidden');
        if (isTooMuch(session)) return channel.refuse('busy');
        save(session, message);
        return parts.onChange(machineId);
      }
      case 'ping':
        return channel.send(linkMessage('pong', {}));
      case 'pong':
        session.pongs++;
        return;
    }
    if (active.get(machineId) !== session) return channel.refuse('forbidden');

    const piecesOf = 'jobId' in message ? `${machineId}/${message.jobId}` : '';
    const verdict = judge(store.read, machineId, message, pieces.get(piecesOf));
    if (isPiece(message)) {
      // Only what is new in a job that goes on. The rest does nothing here, so there is no reason to send much of it.
      const isNew = verdict.is === 'ok' && (message.t !== 'ack' || message.seq > (session.confirmed.get(message.jobId) ?? 0));
      if (!isNew && !spend(session)) return;
      if (isNew && message.t === 'ack') session.confirmed.set(message.jobId, message.seq);
    }
    if (verdict.is === 'forbidden') return channel.refuse('forbidden');
    if (verdict.is === 'ignored') return;
    if (verdict.is === 'gone') {
      const { jobId, epoch } = message as LinkMessage<'job.gone'>;
      return channel.send(linkMessage('job.gone', { jobId, epoch }));
    }
    if (message.t === 'job.offer') {
      const why = refusalOf(linked(machineId)!.lending, message) ?? (store.read.projectCopies(machineId).some(({ projectId }) => projectId === message.projectId) ? null : 'project');
      if (why) return channel.send(linkMessage('job.refused', { jobId: message.jobId, epoch: message.epoch, seq: 1, why }));
    }
    if ((message.t === 'offer' || message.t === 'projects' || message.t === 'mains' || message.t === 'handover.propose') && isTooMuch(session)) return channel.refuse('busy');
    // Before it is handled: after a crash it is better lost than done twice.
    // The number in an `ack` is one of this side.
    if (verdict.is === 'ok' && verdict.job && 'seq' in message && message.t !== 'ack') {
      const { id } = verdict.job;
      const { seq } = message;
      if (UNWRITTEN.has(message.t)) pieces.set(piecesOf, seq);
      else {
        pieces.delete(piecesOf);
        store.tx(w => w.updateRemoteJob(machineId, id, { lastSeq: seq }));
      }
    }
    const receiver = receivers.get(message.t);
    if (!receiver) return channel.refuse('unknown');
    if (receiver(machineId, message, bytes) === 'forbidden') channel.refuse('forbidden');
  };

  return {
    start: () => {
      isRunning = true;
      for (const { id, revokedAt } of store.read.machines()) if (revokedAt === null) look(id);
    },
    stop: async () => {
      isRunning = false;
      for (const id of [...searches.keys()]) stopLooking(id);
      const all = [...active.values(), ...arriving];
      const ids = [...active.keys()];
      active.clear();
      await Promise.all(all.map(session => drop(session)));
      for (const id of ids) {
        if (!linked(id)) continue;
        store.tx(w => w.updateMachine(id, { lastSeenAt: clock() }));
        parts.onChange(id);
      }
    },
    take,
    state: id => {
      const session = active.get(id);
      return !session ? 'offline' : session.isSameVersion ? 'connected' : 'version_mismatch';
    },
    lastHeard: (machineId, jobId) => Math.max(store.read.remoteJob(machineId, jobId)?.lastSeq ?? 0, pieces.get(`${machineId}/${jobId}`) ?? 0),
    send: (id, message, bytes) => {
      const machine = store.read.machine(id);
      const session = active.get(id);
      const name = machine?.name ?? 'The other computer';
      if (!session || machine?.revokedAt !== null) throw new OrcError('unavailable', `"${name}" is not connected right now`);
      if (!session.isSameVersion) throw new OrcError('unavailable', mismatchText(name, session.hello!.version, version));
      session.channel.send(message, bytes);
    },
    drained: async id => active.get(id)?.channel.drained(),
    receive: (name, receiver) => void receivers.set(name, receiver as Receiver),
    cut: async (id, last) => {
      stopLooking(id);
      const all = [...arriving, ...active.values()].filter(({ machineId }) => machineId === id);
      active.delete(id);
      await Promise.all(all.map(session => drop(session, last)));
    },
  };
};
