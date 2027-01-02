import {
  LINK_MAX_BINARY_BYTES,
  LINK_MAX_OPEN_ASKS,
  LINK_MAX_OPEN_TOOLS,
  LINK_MAX_TOOLS_PER_MINUTE,
  LINK_MAX_TURN_BYTES,
  LINK_MAX_TURN_EVENTS,
  LINK_MAX_TURN_PICTURE_BYTES,
  linkMessage,
  MAX_PICTURE_BYTES,
  MAX_SHARED_TASK_TITLE,
  OrcError,
  plainNameOf,
  type AgentEvent,
  type Approve,
  type AwayReason,
  type Caller,
  type DoneEvent,
  type Id,
  type LinkAgentEvent,
  type LinkMessage,
  type LinkMessageName,
  type MachineAccountRecord,
  type Ms,
  type Offer,
  type ProjectRecord,
  type RemoteJobRecord,
  type TaskRecord,
  type ToolName,
  type TurnRequest,
} from '@orc/contracts';
import { limitBackoff } from '@orc/core';
import type { Core } from '../core.ts';
import { need, startsHere } from '../emit.ts';
import { describeError } from '../log.ts';
import { NotNow, NotThere, type Elsewhere, type TurnProviders } from '../places.ts';
import { release } from '../tasks/steps.ts';
import { todoBytes } from '../turns/todos.ts';
import { LinkLost, type JobMessageName, type JobRef, type Jobs } from './jobs.ts';
import { accountKeyOf } from './lending.ts';
import { createOutbox, type Outbox } from './outbox.ts';
import { refusalOf } from './rights.ts';
import type { Sessions } from './sessions.ts';
import type { Sharing } from './sharing.ts';

/** How long a helper that refused or went wrong gets nothing new, unless it says something new itself. */
const REST_MS: Ms = 60_000;
/** For a helper to end an agent that was told to stop. */
const STOP_MS: Ms = 30_000;
/** For the last work to come back while the app closes. */
const CLOSE_MS: Ms = 20_000;
/** Each event is not worth an answer of its own. */
const ACK_EVERY = 32;
const ACK_MS: Ms = 1000;
/** Less than a message holds. */
const MAX_ANSWER_CHARS = 250_000;
const MINUTE: Ms = 60_000;

const GONE: DoneEvent = { type: 'done', outcome: 'interrupted', text: 'The computer that worked on this is gone' };

/** What agents on helpers do for tasks of this computer. */
export interface TasksThere extends Elsewhere {
  /** The helpers that could get a task, for the scheduler. */
  offers(): Map<Id, Offer>;
  /** Why each of the others could not. */
  away(): Map<Id, AwayReason>;
  cut(machineId: Id): void;
  ready(machineId: Id): void;
  /** It has said anew what it lends. */
  offered(machineId: Id): void;
  /** What a helper still has, as it says at each connection. */
  resumed(machineId: Id, jobs: LinkMessage<'resume'>['jobs']): void;
  /** Lets go of tasks whose helper won't come back or no longer takes them. */
  look(): void;
  start(): void;
  /** Takes everything back: this computer no longer talks with others. */
  endAll(): void;
  stop(): void;
}

export interface TasksThereParts {
  core: Core;
  sessions: Pick<Sessions, 'receive' | 'send' | 'state' | 'lastHeard'>;
  jobs: Jobs;
  sharing: Pick<Sharing, 'prepare' | 'collect'>;
  /** Runs a tool of the team, as for an agent here. Returns the text for the agent. */
  callTool(caller: Caller, name: string, args: unknown, requestId: string): Promise<string>;
  /** Those that this agent can use. */
  toolsOf(caller: Caller): ToolName[];
  /** For an answer to an offer. */
  answerMs: Ms;
  /** Longer than the helper goes on by itself. */
  graceMs: Ms;
  onChange(machineId: Id): void;
  /** Who may start can be another now. */
  kick(): void;
}

interface Turn {
  ref: JobRef;
  turnId: Id;
  sessionId: Id;
  approve: Approve;
  out: Outbox;
  events: AgentEvent[];
  end: DoneEvent | null;
  wake(): void;
  isAway: boolean;
  away: NodeJS.Timeout | undefined;
  /** What it has said so far, against one that never stops. */
  said: { events: number; bytes: number; pictures: number };
  pictures: Map<string, { parts: Buffer[]; bytes: number; isWhole: boolean }>;
  asks: Map<Id, AbortController>;
  tools: Set<string>;
  toolTimes: number[];
  ack: { seq: number; count: number; timer: NodeJS.Timeout | undefined };
}

const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;

export const createTasksThere = ({ core, sessions, jobs, sharing, callTool, toolsOf, answerMs, graceMs, onChange, kick }: TasksThereParts): TasksThere => {
  const { store, clock, newId, log } = core;
  const { read } = store;
  const turns = new Map<string, Turn>();
  const resting = new Map<Id, { since: Ms; untilOffer: boolean; timer: NodeJS.Timeout }>();
  /** Helpers that are not there, and whether they have been away for too long. */
  const absent = new Map<Id, { isOver: boolean; timer: NodeJS.Timeout }>();
  /** Jobs of tasks that nobody has worked on there before. */
  const firsts = new Set<Id>();
  let isStopped = false;

  const isWork = ({ kind }: RemoteJobRecord): boolean => kind !== 'check';
  const workOf = (filter: { machineId?: Id; taskId?: Id } = {}): RemoteJobRecord[] => read.openRemoteJobs({ ...filter, direction: 'out' }).filter(isWork);
  const refOf = ({ machineId, id }: RemoteJobRecord): JobRef => ({ machineId, jobId: id });
  const tell = (machineId: Id, message: LinkMessage): void => {
    try {
      sessions.send(machineId, message);
    } catch {
      // It isn't there. When it comes back it says what it still has, and hears then that nobody wants it.
    }
  };

  // Ends ------------------------------------------------------------------------------

  const finish = (turn: Turn, end: DoneEvent): void => {
    if (turn.end) return;
    turn.end = end;
    clearTimeout(turn.away);
    clearTimeout(turn.ack.timer);
    for (const ask of turn.asks.values()) ask.abort();
    turn.wake();
  };
  /** For whatever reason: the turn is over, or the task, or the helper is. */
  const over = (ref: JobRef, epoch: number): void => {
    const turn = turns.get(keyOf(ref));
    if (turn) finish(turn, GONE);
    firsts.delete(ref.jobId);
    const job = read.remoteJob(ref.machineId, ref.jobId);
    // Everything is said, or nobody wants to hear it. Either way the helper ends what may still run.
    tell(ref.machineId, job?.state === 'done' ? linkMessage('job.gone', { jobId: ref.jobId, epoch }) : linkMessage('job.cancel', { jobId: ref.jobId, epoch, seq: (job?.sentSeq ?? 0) + 1 }));
    onChange(ref.machineId);
  };
  const lose = (ref: JobRef): void => {
    const job = read.remoteJob(ref.machineId, ref.jobId);
    if (!job || job.endedAt !== null) return;
    store.tx(w => w.endRemoteJob(ref.machineId, ref.jobId, 'lost', clock()));
    jobs.look();
  };
  /** It sends what no agent would. Its work ends, and the connection stays for the rest. */
  const flooded = (turn: Turn): 'forbidden' => {
    log('warn', 'A helper sent far too much for one turn, so its work was ended', { machineId: turn.ref.machineId });
    rest(turn.ref.machineId, false);
    lose(turn.ref);
    return 'forbidden';
  };

  const rest = (machineId: Id, untilOffer: boolean): void => {
    clearTimeout(resting.get(machineId)?.timer);
    const timer = setTimeout(() => {
      resting.delete(machineId);
      kick();
    }, REST_MS);
    timer.unref();
    resting.set(machineId, { since: clock(), untilOffer, timer });
  };
  const wakeUp = (machineId: Id): void => {
    clearTimeout(resting.get(machineId)?.timer);
    resting.delete(machineId);
  };

  // Giving a task away ------------------------------------------------------------------

  /** What of an error says that the helper is gone, and not that the work can't be done. */
  const placed = (ref: JobRef, error: unknown): unknown => {
    const job = read.remoteJob(ref.machineId, ref.jobId);
    const isGone = error instanceof LinkLost || (error as { details?: { reason?: string } } | null)?.details?.reason === 'gone' || !job || job.endedAt !== null;
    if (!isGone) return error;
    lose(ref);
    return new NotThere('lost');
  };
  const jobOf = (taskId: Id): RemoteJobRecord => {
    const [job] = workOf({ taskId });
    if (!job) throw new NotThere('lost');
    return job;
  };

  const open = async (project: ProjectRecord, taskId: Id, signal: AbortSignal): Promise<string> => {
    const job = jobOf(taskId);
    const ref = refOf(job);
    const { machineId } = job;
    jobs.onOver(ref, () => over(ref, job.epoch));
    onChange(machineId);
    const account = read.account(need(read.openTaskSession(taskId), 'session').accountId);
    const accountKey = account && accountKeyOf(account);
    try {
      if (accountKey === null) throw new NotThere('refused');
      const title = plainNameOf(need(read.task(taskId), 'task').title.replace(/\s+/g, ' '), MAX_SHARED_TASK_TITLE, 'Task');
      const work = { kind: job.kind as 'report' | 'change', taskId, role: need(job.role, 'role'), accountKey, title };
      let answer;
      try {
        answer = await jobs.during(ref, ['job.accepted', 'job.refused'], signal, async talk => {
          talk.say('job.offer', { projectId: project.id, mainEpoch: project.mainEpoch, work, foreign: job.isForeign, full: job.isFull });
          return (await talk.next(answerMs)).message;
        });
      } catch (error) {
        if (signal.aborted || read.remoteJob(machineId, job.id)?.endedAt !== null) throw error;
        // Nobody knows whether it has heard it. If so, it is told at once or at the next connection that this is over.
        rest(machineId, false);
        throw new NotThere('refused');
      }
      if (answer.t === 'job.refused') {
        log('info', `A helper refused a task: ${answer.why}`, { machineId });
        rest(machineId, true);
        throw new NotThere('refused');
      }
      store.tx(w => w.updateRemoteJob(machineId, job.id, { state: 'running' }));
      await sharing.prepare(ref, signal);
      firsts.delete(job.id);
      // Its own folder, whose name is no business of this computer.
      return '';
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw error instanceof NotThere ? error : placed(ref, error);
    }
  };

  const workspace: Elsewhere['workspace'] = {
    forReading: (project, taskId, signal) => open(project, taskId, signal),
    prepare: (project, taskId, _config, signal) => open(project, taskId, signal),
    commit: async (_project, { id, kind }, message, closing) => {
      const job = jobOf(id);
      if (kind === 'report') return null;
      const ref = refOf(job);
      const late = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const hurry = (): void => void (timer = setTimeout(() => late.abort(new NotNow()), sessions.state(job.machineId) === 'connected' ? CLOSE_MS : 0));
      if (closing.aborted) hurry();
      else closing.addEventListener('abort', hurry, { once: true });
      try {
        return await sharing.collect(ref, message, late.signal);
      } catch (error) {
        if (late.signal.aborted || isStopped) throw new NotNow();
        throw placed(ref, error);
      } finally {
        clearTimeout(timer);
        closing.removeEventListener('abort', hurry);
      }
    },
  };

  // A turn --------------------------------------------------------------------------------

  const say = <N extends JobMessageName>(turn: Turn, name: N, body: Parameters<typeof turn.out.say<N>>[1], bytes?: Uint8Array): void => {
    if (turn.end === null) turn.out.say(name, body, bytes);
  };
  /** All of it from the records here. The helper only names its own job and turn. */
  const callerOf = ({ sessionId, turnId }: Turn): Caller => {
    const { projectId, taskId } = need(read.session(sessionId), 'session');
    return { sessionId, turnId, projectId, taskId, role: 'worker' };
  };
  const begin = (turn: Turn, { images = [], ...request }: TurnRequest, accountKey: string): void => {
    for (const [index, { type, data }] of images.entries()) {
      const whole = Buffer.from(data, 'base64');
      for (let at = 0; at < whole.length; at += LINK_MAX_BINARY_BYTES) {
        const piece = whole.subarray(at, at + LINK_MAX_BINARY_BYTES);
        say(turn, 'turn.image', { index, type, bytes: piece.length, isLast: at + piece.length >= whole.length }, piece);
      }
    }
    say(turn, 'turn.start', {
      turnId: turn.turnId,
      sessionId: turn.sessionId,
      resume: request.resumeRef !== undefined,
      accountKey,
      prompt: request.prompt,
      instructions: request.instructions,
      images: images.length,
      model: request.model ?? null,
      effort: request.effort ?? null,
      access: request.access,
      isAutoReviewed: request.isAutoReviewed ?? false,
      hasTodo: request.hasTodo ?? false,
      tools: toolsOf(callerOf(turn)) as LinkMessage<'turn.start'>['tools'],
    });
  };

  const suspend = (turn: Turn): void => {
    if (turn.isAway || turn.end) return;
    turn.isAway = true;
    turn.out.pause();
    clearTimeout(turn.ack.timer);
    turn.ack.timer = undefined;
    turn.away = setTimeout(() => {
      log('warn', 'A helper did not come back in time, so its task is given up', { machineId: turn.ref.machineId });
      lose(turn.ref);
    }, graceMs);
    store.tx(w => w.updateRemoteJob(turn.ref.machineId, turn.ref.jobId, { leaseUntil: clock() + graceMs }));
  };

  /** Runs on the helper what the runner here wants. To the runner it looks like a provider of this computer. */
  async function* run(request: TurnRequest, approve: Approve): AsyncGenerator<AgentEvent> {
    const { turnId, signal } = request;
    const session = need(read.session(need(read.turn(turnId), 'turn').sessionId), 'session');
    const [job] = workOf({ taskId: session.taskId! });
    const account = read.account(session.accountId);
    const accountKey = account && accountKeyOf(account);
    if (!job || accountKey === null) return yield GONE;
    const ref = refOf(job);
    const key = keyOf(ref);
    let wake = (): void => {};
    const turn: Turn = {
      ref,
      turnId,
      sessionId: session.id,
      approve,
      out: createOutbox(jobs, ref),
      events: [],
      end: null,
      wake: () => wake(),
      isAway: false,
      away: undefined,
      said: { events: 0, bytes: 0, pictures: 0 },
      pictures: new Map(),
      asks: new Map(),
      tools: new Set(),
      toolTimes: [],
      ack: { seq: 0, count: 0, timer: undefined },
    };
    turns.set(key, turn);
    let stopping: NodeJS.Timeout | undefined;
    const onStop = (): void => {
      if (turn.end) return;
      const stopped: DoneEvent = { type: 'done', outcome: 'interrupted', text: 'Stopped' };
      say(turn, 'turn.stop', { turnId });
      // Whoever stops it doesn't wait for a computer that is away. It is told when it is back, at the latest before its work is stored.
      if (turn.isAway) return finish(turn, stopped);
      stopping = setTimeout(() => finish(turn, stopped), STOP_MS);
    };
    try {
      store.tx(w => w.updateRemoteJob(ref.machineId, ref.jobId, { turnId }));
      if (signal.aborted) finish(turn, { type: 'done', outcome: 'interrupted', text: 'Stopped' });
      else {
        begin(turn, request, accountKey);
        signal.addEventListener('abort', onStop, { once: true });
        if (sessions.state(ref.machineId) !== 'connected') suspend(turn);
      }
      for (;;) {
        for (let event = turn.events.shift(); event; event = turn.events.shift()) yield event;
        if (turn.end) return yield turn.end;
        await new Promise<void>(resolve => (wake = resolve));
      }
    } catch (error) {
      // An adapter never throws.
      log('error', 'A turn on another computer failed', { turnId, ...describeError(error) });
      const text = error instanceof OrcError && error.code !== 'internal' ? error.message : 'The turn could not be given to the other computer. The log of the app has the details';
      const failed: DoneEvent = { type: 'done', outcome: 'error', kind: 'other', text };
      finish(turn, failed);
      yield failed;
    } finally {
      signal.removeEventListener('abort', onStop);
      clearTimeout(stopping);
      finish(turn, GONE);
      if (turns.get(key) === turn) turns.delete(key);
    }
  }
  const provider: TurnProviders['claude'] = { run };

  // What helpers say ------------------------------------------------------------------------

  type TurnMessage = LinkMessage<Extract<LinkMessageName, 'turn.event' | 'turn.picture' | 'turn.ask' | 'turn.askGone' | 'turn.tool'>>;
  /** The turn that this is about, as long as it runs. By the records of this computer: the helper only names it. */
  const turnOf = (machineId: Id, { jobId, turnId }: TurnMessage): Turn | 'over' | 'forbidden' => {
    const job = read.remoteJob(machineId, jobId);
    if (!job || !isWork(job) || job.turnId !== turnId || job.taskId === null) return 'forbidden';
    const turn = turns.get(keyOf({ machineId, jobId }));
    const task = read.task(job.taskId);
    const isCurrent = task?.state === 'running' && task.machineId === machineId && task.runEpoch === job.epoch && read.turn(turnId)?.state === 'running';
    return !turn || turn.end || turn.turnId !== turnId || !isCurrent ? 'over' : turn;
  };
  const confirm = (turn: Turn, seq: number): void => {
    const { ack } = turn;
    ack.seq = seq;
    const now = (): void => {
      clearTimeout(ack.timer);
      ack.timer = undefined;
      ack.count = 0;
      jobs.ack(turn.ref, ack.seq);
    };
    if (++ack.count >= ACK_EVERY) now();
    else ack.timer ??= setTimeout(now, ACK_MS);
  };

  /** Only of the account on that computer. The one of this computer has its own sandbox and sign-in, and the helper can't say anything about those. */
  const noteAccount = (machineId: Id, sessionId: Id, change: (account: MachineAccountRecord, at: Ms) => Partial<MachineAccountRecord>): void => {
    const account = read.account(need(read.session(sessionId), 'session').accountId);
    const key = account && accountKeyOf(account);
    const all = read.machineAccounts(machineId);
    if (!all.some(({ accountKey }) => accountKey === key)) return;
    store.tx(w => w.saveMachineAccounts(machineId, all.map(({ machineId: _, ...one }) => (one.accountKey === key ? { ...one, ...withoutMachine(change({ ...one, machineId }, clock())) } : one))));
  };
  const withoutMachine = ({ machineId: _, ...rest }: Partial<MachineAccountRecord>) => rest;
  const merged = (known: MachineAccountRecord['readings'], fresh: MachineAccountRecord['readings']) => [...known.filter(({ label }) => !fresh.some(one => one.label === label)), ...fresh];
  const noteEnd = (turn: Turn, done: DoneEvent): void => {
    const { machineId } = turn.ref;
    if (done.outcome === 'limit') {
      const { model, resetsAt } = done;
      noteAccount(machineId, turn.sessionId, ({ readings }, at) => {
        if (model === null) return { limitedUntil: limitBackoff({ resetsAt, strikes: 0, now: at }).limitedUntil };
        const known = readings.find(reading => reading.model === model);
        return { readings: merged(readings, [{ label: known?.label ?? `limit-${model}`, minutes: known?.minutes ?? null, usedPct: 100, resetsAt: resetsAt !== null && resetsAt > at ? resetsAt : null, model, observedAt: at }]) };
      });
    } else if (done.outcome === 'error' && done.kind === 'auth') noteAccount(machineId, turn.sessionId, () => ({ signedIn: false }));
    else if (done.outcome === 'error' && done.kind === 'sandbox') noteAccount(machineId, turn.sessionId, () => ({ canWrite: false }));
  };

  const take = (turn: Turn, event: LinkAgentEvent): void => {
    const give = (one: AgentEvent): void => {
      turn.events.push(one);
      turn.wake();
    };
    switch (event.type) {
      case 'session':
        // Its real name stays on the helper, which knows by the id of this one what it means.
        return give({ type: 'session', ref: turn.sessionId });
      case 'quota':
        noteAccount(turn.ref.machineId, turn.sessionId, ({ readings }, at) => ({ readings: merged(readings, event.windows.map(window => ({ ...window, observedAt: at }))) }));
        return give({ type: 'alive' });
      case 'tool': {
        const { picture, ...rest } = event;
        const sent = turn.pictures.get(event.callId);
        if (event.phase === 'end') turn.pictures.delete(event.callId);
        const isWhole = picture !== undefined && sent?.isWhole === true && sent.bytes === picture.bytes;
        return give({ ...rest, ...(isWhole && { picture: { data: Buffer.concat(sent.parts).toString('base64') } }) } as AgentEvent);
      }
      case 'done':
        noteEnd(turn, event as DoneEvent);
        return finish(turn, event as DoneEvent);
      default:
        return give(event as AgentEvent);
    }
  };

  sessions.receive('turn.event', (machineId, message) => {
    const turn = turnOf(machineId, message);
    // What was on its way when the turn ended.
    if (turn === 'over') return;
    if (turn === 'forbidden') return turn;
    const { event, seq } = message;
    turn.said.events++;
    turn.said.bytes += 'text' in event ? event.text.length : 'summary' in event ? event.summary.length : 'steps' in event ? todoBytes(event.steps) : 0;
    if (turn.said.events > LINK_MAX_TURN_EVENTS || turn.said.bytes > LINK_MAX_TURN_BYTES) return flooded(turn);
    confirm(turn, seq);
    if (event.type === 'done') jobs.ack(turn.ref, seq);
    take(turn, event);
  });
  sessions.receive('turn.picture', (machineId, message, bytes) => {
    const turn = turnOf(machineId, message);
    if (turn === 'over') return;
    if (turn === 'forbidden' || !bytes) return 'forbidden';
    const { callId, isLast, seq } = message;
    const known = turn.pictures.get(callId) ?? { parts: [], bytes: 0, isWhole: false };
    if (known.isWhole) return 'forbidden';
    known.parts.push(bytes);
    known.bytes += bytes.length;
    known.isWhole = isLast;
    turn.pictures.set(callId, known);
    turn.said.pictures += bytes.length;
    if (known.bytes > MAX_PICTURE_BYTES || turn.said.pictures > LINK_MAX_TURN_PICTURE_BYTES) return flooded(turn);
    confirm(turn, seq);
  });
  sessions.receive('turn.ask', (machineId, message) => {
    const turn = turnOf(machineId, message);
    if (turn === 'over') return;
    if (turn === 'forbidden') return turn;
    const { turnId, askId, title, detail, seq } = message;
    if (turn.asks.has(askId)) return 'forbidden';
    if (turn.asks.size >= LINK_MAX_OPEN_ASKS) return flooded(turn);
    const gone = new AbortController();
    turn.asks.set(askId, gone);
    confirm(turn, seq);
    void turn.approve({ turnId, title, detail, signal: gone.signal }).then(answer => {
      if (!turn.asks.delete(askId) || gone.signal.aborted) return;
      say(turn, 'turn.answer', { turnId, askId, decision: answer === 'allow' ? 'allow' : 'deny', ...(typeof answer === 'object' && { refused: answer.refused.slice(0, 20_000) }) });
    });
  });
  sessions.receive('turn.askGone', (machineId, message) => {
    const turn = turnOf(machineId, message);
    if (turn === 'over') return;
    if (turn === 'forbidden') return turn;
    confirm(turn, message.seq);
    turn.asks.get(message.askId)?.abort();
    turn.asks.delete(message.askId);
  });
  sessions.receive('turn.tool', (machineId, message) => {
    const turn = turnOf(machineId, message);
    // Unlike text, a tool can change something. Nobody calls one after the end.
    if (turn === 'over' || turn === 'forbidden') return 'forbidden';
    const { turnId, requestId, name, args, seq } = message;
    confirm(turn, seq);
    const answer = (ok: boolean, text: string): void =>
      say(turn, 'turn.toolResult', text.length > MAX_ANSWER_CHARS ? { turnId, requestId, ok: false, text: 'too_large: The answer is too long. Ask for less' } : { turnId, requestId, ok, text });
    const now = performance.now();
    turn.toolTimes = [...turn.toolTimes.filter(at => at > now - MINUTE), now];
    if (turn.tools.has(requestId)) return;
    if (turn.tools.size >= LINK_MAX_OPEN_TOOLS || turn.toolTimes.length > LINK_MAX_TOOLS_PER_MINUTE) return answer(false, 'busy: Too many calls at once. Wait a moment, then try again');
    turn.tools.add(requestId);
    callTool(callerOf(turn), name, args, requestId)
      .then(
        text => answer(true, text),
        (error: unknown) => {
          if (error instanceof OrcError) return answer(false, `${error.code}: ${error.message}`);
          log('error', 'A team tool failed', { sessionId: turn.sessionId, ...describeError(error) });
          answer(false, 'internal: The tool failed.');
        },
      )
      .finally(() => turn.tools.delete(requestId));
  });
  jobs.onGone(ref => {
    const job = read.remoteJob(ref.machineId, ref.jobId);
    if (job?.direction === 'out' && isWork(job)) lose(ref);
  });

  // Coming and going ------------------------------------------------------------------------

  const offers = (): Map<Id, Offer> => {
    const all = new Map<Id, Offer>();
    if (isStopped) return all;
    for (const { id, offer, revokedAt } of read.machines()) {
      if (revokedAt !== null || !offer || offer.mode !== 'custom' || sessions.state(id) !== 'connected') continue;
      all.set(id, resting.has(id) ? { ...offer, free: 0 } : offer);
    }
    return all;
  };

  const away = (): Map<Id, AwayReason> => {
    const all = new Map<Id, AwayReason>();
    for (const { id, offer, revokedAt } of read.machines()) {
      if (revokedAt !== null) continue;
      const state = isStopped ? 'offline' : sessions.state(id);
      if (state !== 'connected') all.set(id, state === 'offline' ? 'offline' : 'version');
      else if (offer?.mode !== 'custom') all.set(id, offer?.mode ?? 'off');
    }
    return all;
  };

  /** Why a task can't stay with its helper. Null when it only has to wait. */
  const isLeft = (task: TaskRecord & { machineId: Id }): boolean => {
    const { projectId, machineId, state, kind, role, makers, headSha } = task;
    const machine = read.machine(machineId);
    if (!machine || machine.revokedAt !== null || !read.projectHelpers(projectId).some(helper => helper.machineId === machineId)) return true;
    // From here on it is about the next turn.
    if (state !== 'ready') return false;
    if (sessions.state(machineId) !== 'connected') return absent.get(machineId)?.isOver === true;
    if (!machine.offer) return false;
    const full = kind === 'change' && read.project(projectId)?.approvalMode === 'full';
    const foreign = makers.some(maker => maker !== machineId) && !(headSha !== null && read.mergeApproval(task.id, headSha) !== null);
    return refusalOf(machine.offer, { work: { kind, role }, full, foreign }) !== null;
  };
  const look = (): void => {
    if (isStopped || read.machines().length === 0) return;
    const left = read
      .tasks({ states: ['ready', 'verifying', 'review', 'needs_owner'] })
      .filter((task): task is TaskRecord & { machineId: Id } => task.machineId !== null && startsHere(read, task.projectId) && isLeft(task as TaskRecord & { machineId: Id }));
    if (left.length === 0) return;
    store.tx(w => left.forEach(({ id }) => release(w, id, clock())));
  };
  const isAbsent = (machineId: Id): void => {
    if (absent.has(machineId)) return;
    const timer = setTimeout(() => {
      const entry = absent.get(machineId);
      if (entry) entry.isOver = true;
      look();
    }, graceMs);
    timer.unref();
    absent.set(machineId, { isOver: false, timer });
  };

  return {
    given: (w, { id: taskId, projectId, machineId, kind, role, makers, headSha, runEpoch }, isFirst, at) => {
      if (machineId === null) throw new NotThere('lost');
      const id = newId();
      const epoch = runEpoch + 1;
      w.updateTask(taskId, { runEpoch: epoch }, at);
      w.createRemoteJob({
        machineId, id, direction: 'out', projectId, taskId, kind, epoch, createdAt: at, role,
        isFull: kind === 'change' && need(w.project(projectId), 'project').approvalMode === 'full',
        isForeign: makers.some(maker => maker !== machineId) && !(headSha !== null && w.mergeApproval(taskId, headSha) !== null),
      });
      if (isFirst) firsts.add(id);
    },
    isFirst: taskId => workOf({ taskId }).some(({ id }) => firsts.has(id)),
    workspace,
    providers: { claude: provider, codex: provider },
    offers,
    away,

    cut: machineId => {
      for (const turn of [...turns.values()]) if (turn.ref.machineId === machineId) suspend(turn);
      if (!isStopped) isAbsent(machineId);
    },
    ready: machineId => {
      clearTimeout(absent.get(machineId)?.timer);
      absent.delete(machineId);
      wakeUp(machineId);
    },
    offered: machineId => {
      if (resting.get(machineId)?.untilOffer) wakeUp(machineId);
    },
    resumed: (machineId, listed) => {
      const has = new Map(listed.map(({ jobId, acked }) => [jobId, acked]));
      for (const job of workOf({ machineId })) {
        const ref = refOf(job);
        const acked = has.get(job.id);
        // One that was only offered is taken back by whoever waits for the answer.
        if (acked === undefined) {
          if (job.state === 'running') lose(ref);
          continue;
        }
        const turn = turns.get(keyOf(ref));
        if (!turn?.isAway || turn.end) continue;
        turn.isAway = false;
        clearTimeout(turn.away);
        store.tx(w => w.updateRemoteJob(machineId, job.id, { leaseUntil: null }));
        tell(machineId, linkMessage('job.go', { jobId: job.id, epoch: job.epoch, from: sessions.lastHeard(machineId, job.id) + 1 }));
        turn.out.resume(acked + 1);
      }
    },
    look,
    start: () => {
      for (const job of workOf()) {
        const ref = refOf(job);
        jobs.onOver(ref, () => over(ref, job.epoch));
        // Its worker sees to the rest: it stores the work of a turn, or begins again.
        if (!read.settings().machine.link || job.taskId === null || read.task(job.taskId)?.state !== 'running') store.tx(w => w.endRemoteJob(job.machineId, job.id, 'cancelled', clock()));
      }
      jobs.look();
      for (const { id, revokedAt } of read.machines()) if (revokedAt === null) isAbsent(id);
      look();
    },
    endAll: () => {
      const all = workOf();
      if (all.length === 0) return;
      store.tx(w => all.forEach(({ machineId, id }) => w.endRemoteJob(machineId, id, 'cancelled', clock())));
      jobs.look();
    },
    stop: () => {
      isStopped = true;
      for (const { timer } of [...absent.values(), ...resting.values()]) clearTimeout(timer);
      for (const turn of [...turns.values()]) finish(turn, GONE);
    },
  };
};
