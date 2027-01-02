import {
  checkPicture,
  LINK_MAX_BINARY_BYTES,
  LINK_MAX_OPEN_ASKS,
  LINK_MAX_OPEN_TOOLS,
  LINK_MAX_TOOLS_PER_MINUTE,
  LINK_MAX_TURN_BYTES,
  LINK_MAX_TURN_EVENTS,
  LINK_MAX_TURN_PICTURE_BYTES,
  MAX_PICTURE_BYTES,
  OrcError,
  agentEventSchema,
  canBeLent,
  TEXT_BATCH_MS,
  type AccountRecord,
  type AgentEvent,
  type ApprovalAnswer,
  type ApprovalRequest,
  type Caller,
  type DoneEvent,
  type Id,
  type JobRefusal,
  type LinkAgentEvent,
  type LinkMessage,
  type Ms,
  type PictureType,
  type RemoteJobRecord,
  type SeenPicture,
  type TeamService,
  type ToolName,
  type TurnImage,
} from '@orc/contracts';
import { startFailure } from '@orc/core';
import { worktreeEnv } from '@orc/git';
import { hashToken, newAgentToken } from '../access/tokens.ts';
import { forProvider } from '../accounts/records.ts';
import type { Core } from '../core.ts';
import { emitAccount, emitQuota } from '../emit.ts';
import { describeError } from '../log.ts';
import { readSeenFile } from '../pictures/seenFile.ts';
import type { TurnProviders } from '../places.ts';
import { createStreamRedactor, redact, redactDeep, type StreamRedactor } from '../redact.ts';
import { cut } from '../tasks/text.ts';
import { applyToAccount } from '../turns/outcome.ts';
import { paceTodo, type TodoPace } from '../turns/todos.ts';
import type { Copies } from './copies.ts';
import type { Helping } from './helping.ts';
import type { JobRef, Jobs } from './jobs.ts';
import { accountKeyOf } from './lending.ts';
import type { LentWorks } from './lentWorks.ts';
import { createOutbox, type Outbox } from './outbox.ts';
import type { Sessions } from './sessions.ts';

/** Text of an agent goes out in groups, and a sign of life only now and then: the main accepts only so many messages in a minute. */
const TEXT_MS: Ms = Math.max(250, TEXT_BATCH_MS);
const ALIVE_MS: Ms = 10_000;
/** What may wait for a main that is away. An agent that says more is stopped. */
const MAX_WAITING_BYTES = 8 * 1024 ** 2;
/** Less than a message holds, also when each character takes several bytes. */
const MAX_TEXT = 150_000;
const MAX_SUMMARY = 10_000;
const MAX_ASK_CHARS = 200_000;
const MAX_TITLE = 500;
const MAX_NAME = 200;
const MINUTE: Ms = 60_000;
/** Somewhat below what the main allows, whose minute is not quite the same. */
const MAX_TOOLS = LINK_MAX_TOOLS_PER_MINUTE - 20;

/** A quarter of what one turn may send. The rest is for what the agent says and does. Beyond it, only its last list is sent. */
const TODO_BUDGET = { lists: LINK_MAX_TURN_EVENTS / 4, bytes: LINK_MAX_TURN_BYTES / 4 };

const STOPPED: DoneEvent = { type: 'done', outcome: 'interrupted', text: 'Stopped' };

/** The agents that work here for other computers. */
export interface TasksHere {
  /** The account for a task, or why this computer doesn't take it. */
  accountFor(machineId: Id, work: Extract<LinkMessage<'job.offer'>['work'], { accountKey: string }>, isFull: boolean): { accountId: Id } | { why: JobRefusal };
  /** Ends the turns of these jobs. Resolves when none of their programs runs any more. */
  idle(of: { machineId: Id; jobId?: Id; projectId?: Id; taskId?: Id }): Promise<void>;
  /** Whether an agent works on this job now. */
  isBusy(ref: JobRef): boolean;
  /** The main has asked for the rest, from this number on. */
  go(ref: JobRef, from: number): void;
  cut(machineId: Id): void;
  /**
   * The team tools of these agents. Their tokens are known only here, and each one reaches nothing but the main of its own job:
   * for the team of this computer they don't exist.
   */
  team: TeamService;

  /** Resolves when nothing runs any more. */
  settled(): Promise<void>;
}

export interface TasksHereParts {
  core: Core;
  providers: TurnProviders;
  sessions: Pick<Sessions, 'receive'>;
  jobs: Jobs;
  copies: Pick<Copies, 'use' | 'placeOf'>;
  folderOf: Helping['folderOf'];
  /** For the page of this computer. It gets what the main gets, and never changes that. */
  shown: Pick<LentWorks, 'started' | 'heard' | 'doing' | 'asks' | 'answered'>;
  mcpUrl(): string;
  /** What runs here for this main has changed. */
  onChange(machineId: Id): void;
}

interface Running {
  ref: JobRef;
  job: RemoteJobRecord;
  start: LinkMessage<'turn.start'>;
  out: Outbox;
  stop: AbortController;
  isOver: boolean;
  quiet: Promise<void>;
  tokenHash: string;
  asks: Map<Id, (answer: ApprovalAnswer) => void>;
  tools: Map<string, { promise: Promise<unknown>; resolve(text: string): void; reject(error: unknown): void }>;
  toolTimes: number[];
  /** Live text that waits to be sent, by its block. */
  texts: Map<string, { redactor: StreamRedactor; ready: string }>;
  textTimer: NodeJS.Timeout | undefined;
  aliveAt: number;
  todo: TodoPace;
  pictureBytes: number;
}

const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;
const failed = (kind: Extract<DoneEvent, { outcome: 'error' }>['kind'], text: string): DoneEvent => ({ type: 'done', outcome: 'error', kind, text });

export const createTasksHere = ({ core, providers, sessions, jobs, copies, folderOf, shown, mcpUrl, onChange }: TasksHereParts): TasksHere => {
  const { store, clock, newId, log, platform, dataDir } = core;
  const { read } = store;
  const turns = new Map<string, Running>();
  const tokens = new Map<string, Running>();
  const images = new Map<string, { type: PictureType; parts: Buffer[]; bytes: number; isWhole: boolean }[]>();
  const works = new Set<Promise<void>>();

  // Events --------------------------------------------------------------------------------------

  const say: Outbox['say'] extends (...args: infer A) => void ? (turn: Running, ...args: A) => void : never = (turn, ...args) => {
    turn.out.say(...args);
    if (!turn.out.isPaused() || turn.out.size() <= MAX_WAITING_BYTES) return;
    log('warn', 'An agent said too much while its main was away, so its work was ended', { machineId: turn.ref.machineId });
    end(turn.ref);
  };
  const end = ({ machineId, jobId }: JobRef): void => {
    store.tx(w => w.endRemoteJob(machineId, jobId, 'cancelled', clock()));
    jobs.look();
  };
  const sendEvent = (turn: Running, event: LinkAgentEvent): void => {
    const parsed = agentEventSchema.safeParse(event);
    if (!parsed.success) {
      log('warn', 'An event of an agent has a form that the main would refuse, so it was left out', { type: event.type });
      if (event.type !== 'done') return;
    }
    const sent: LinkAgentEvent = parsed.success ? parsed.data : { type: 'done', outcome: 'error', kind: 'process', text: 'The agent ended in a way that could not be passed on' };
    say(turn, 'turn.event', { turnId: turn.start.turnId, event: sent });
    shown.heard(turn.ref, sent);
  };
  const flushTexts = (turn: Running): void => {
    clearTimeout(turn.textTimer);
    turn.textTimer = undefined;
    for (const [block, text] of turn.texts) {
      if (text.ready === '') continue;
      const { ready } = text;
      text.ready = '';
      for (let at = 0; at < ready.length; at += MAX_TEXT) sendEvent(turn, { type: 'text_delta', block, text: ready.slice(at, at + MAX_TEXT) });
    }
  };

  /** Reads it here, because a path means nothing on the other computer. Only what lies in the folder of the task. */
  const pictureOf = (turn: Running, picture: SeenPicture, account: AccountRecord, cwd: string): Buffer | null => {
    try {
      const bytes = 'data' in picture ? Buffer.from(picture.data, 'base64') : readSeenFile(picture.path, { cwd, account }, dataDir, { onlyOwn: true });
      if (!bytes || bytes.length > MAX_PICTURE_BYTES || turn.pictureBytes + bytes.length > LINK_MAX_TURN_PICTURE_BYTES || !('type' in checkPicture(bytes))) return null;
      turn.pictureBytes += bytes.length;
      return bytes;
    } catch {
      return null;
    }
  };

  const pass = (turn: Running, event: Exclude<AgentEvent, DoneEvent>, account: AccountRecord, cwd: string): void => {
    const { machineId } = turn.ref;
    if (event.type === 'text_delta') {
      const block = cut(event.block, MAX_NAME);
      const text = turn.texts.get(block) ?? { redactor: createStreamRedactor(), ready: '' };
      turn.texts.set(block, text);
      text.ready += text.redactor.push(event.text);
      turn.textTimer ??= setTimeout(() => flushTexts(turn), TEXT_MS);
      return;
    }
    // A list that is held back is a sign of life as well.
    if (event.type === 'todo') turn.todo.heard(event);
    if (event.type === 'activity') shown.doing(turn.ref, event.activity);
    // What a command prints stays on this computer.
    if (event.type === 'alive' || event.type === 'todo' || event.type === 'output' || event.type === 'activity') {
      if (performance.now() - turn.aliveAt < ALIVE_MS) return;
      turn.aliveAt = performance.now();
      return sendEvent(turn, { type: 'alive' });
    }
    if (event.type === 'text') turn.texts.delete(cut(event.block, MAX_NAME));
    flushTexts(turn);
    switch (event.type) {
      case 'session': {
        const { sessionId } = turn.start;
        const { projectId, taskId } = turn.job;
        store.tx(w => w.saveLentSession({ machineId, sessionId, projectId, taskId: taskId!, accountId: account.id, providerRef: event.ref, createdAt: clock() }));
        return sendEvent(turn, { type: 'session' });
      }
      case 'text':
        return sendEvent(turn, { type: 'text', block: cut(event.block, MAX_NAME), text: cut(redact(event.text), MAX_TEXT) });
      case 'tool': {
        const { picture, skills, output: _, ...rest } = event;
        const callId = event.callId.length > MAX_NAME ? hashToken(event.callId) : event.callId;
        const bytes = picture ? pictureOf(turn, picture, account, cwd) : null;
        for (let at = 0; bytes && at < bytes.length; at += LINK_MAX_BINARY_BYTES) {
          const piece = bytes.subarray(at, at + LINK_MAX_BINARY_BYTES);
          say(turn, 'turn.picture', { turnId: turn.start.turnId, callId, bytes: piece.length, isLast: at + piece.length >= bytes.length }, piece);
        }
        return sendEvent(turn, {
          ...rest,
          callId,
          name: cut(event.name, MAX_NAME),
          summary: cut(redact(event.summary), MAX_SUMMARY),
          ...(bytes && { picture: { bytes: bytes.length } }),
          ...(skills && { skills: skills.slice(0, 50).map(skill => cut(redact(skill), MAX_NAME)) }),
        });
      }
      case 'quota':
        store.tx(w => {
          w.saveQuota(account.id, event.windows.map(window => ({ ...window, observedAt: clock(), source: 'turn' })));
          emitQuota(w, account.id, clock());
        });
        return sendEvent(turn, event);
      case 'using':
        return sendEvent(turn, event);
    }
  };

  /** As for an agent of this computer: what the end says of the account counts here as well. */
  const noteEnd = (accountId: Id, model: string | null, done: DoneEvent, hadOutput: boolean): void => {
    const { outcome } = done;
    const errorKind = outcome === 'error' ? done.kind : null;
    const reason = outcome === 'ok' ? null : cut(redact(done.text).trim() || 'No reason was given', 2000);
    store.tx(w => {
      const at = clock();
      applyToAccount(w, accountId, done, reason, at);
      const failure = startFailure({ outcome, errorKind, reason, hadOutput });
      if (failure) w.countStartFailure(accountId, model, { ...failure, at });
      else if (hadOutput || outcome === 'ok') w.clearStartFailures(accountId, model);
      emitAccount(w, accountId, at);
    });
  };

  // What it asks for -----------------------------------------------------------------------------

  const ask = (turn: Running, { title, detail, signal }: ApprovalRequest): Promise<ApprovalAnswer> => {
    const over = AbortSignal.any([signal, turn.stop.signal]);
    if (over.aborted || turn.isOver) return Promise.resolve('deny');
    const safe = redactDeep(detail);
    if (turn.asks.size >= LINK_MAX_OPEN_ASKS) return Promise.resolve({ refused: 'Too many requests are open. Wait for the answers first.' });
    if (JSON.stringify(safe).length > MAX_ASK_CHARS) return Promise.resolve({ refused: 'It is too long for somebody to decide about it. Do it in smaller steps.' });
    flushTexts(turn);
    const askId = newId();
    const { turnId } = turn.start;
    return new Promise(resolve => {
      const answer = (given: ApprovalAnswer): void => {
        if (!turn.asks.delete(askId)) return;
        over.removeEventListener('abort', onGone);
        shown.answered(turn.ref, askId);
        resolve(given);
      };
      const onGone = (): void => {
        if (!turn.asks.has(askId)) return;
        answer('deny');
        if (!turn.isOver) say(turn, 'turn.askGone', { turnId, askId });
      };
      turn.asks.set(askId, answer);
      over.addEventListener('abort', onGone, { once: true });
      const asked = cut(redact(title), MAX_TITLE);
      shown.asks(turn.ref, askId, asked);
      say(turn, 'turn.ask', { turnId, askId, title: asked, detail: safe });
    });
  };

  const team: TeamService = {
    authenticate: token => {
      const turn = tokens.get(hashToken(token));
      if (!turn || turn.isOver || turn.stop.signal.aborted) return null;
      const { projectId, taskId } = turn.job;
      return { sessionId: turn.tokenHash, turnId: turn.start.turnId, projectId, taskId, role: 'worker' };
    },
    tools: ({ sessionId }: Caller): ToolName[] => tokens.get(sessionId)?.start.tools ?? [],
    call: async ({ sessionId }, name, input, requestId) => {
      const turn = tokens.get(sessionId);
      const gone = (): OrcError => new OrcError('expired', 'Your turn has ended');
      if (!turn || turn.isOver) throw gone();
      const same = turn.tools.get(requestId);
      if (same) return same.promise;
      const args = redactDeep(input) as Record<string, unknown>;
      if (JSON.stringify(args).length > MAX_ASK_CHARS) throw new OrcError('invalid', 'This is too long. Say it in fewer words');
      const now = performance.now();
      turn.toolTimes = [...turn.toolTimes.filter(at => at > now - MINUTE), now];
      if (turn.tools.size >= LINK_MAX_OPEN_TOOLS || turn.toolTimes.length > MAX_TOOLS) throw new OrcError('busy', 'Too many calls at once. Wait a moment, then try again');
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      // Also when nobody waits for it any more.
      promise.catch(() => {});
      const settle = <T>(pass: (value: T) => void) => (value: T): void => {
        if (turn.tools.delete(requestId)) pass(value);
      };
      turn.tools.set(requestId, {
        promise,
        resolve: settle((text: string) => {
          try {
            resolve(JSON.parse(text));
          } catch {
            resolve(text);
          }
        }),
        reject: settle(reject),
      });
      say(turn, 'turn.tool', { turnId: turn.start.turnId, requestId, name: name as LinkMessage<'turn.tool'>['name'], args });
      return promise;
    },
  };

  // A turn -----------------------------------------------------------------------------------------

  /** Why it can't begin. Said as the end of the turn, so that the main knows what to do with its task. */
  const obstacle = ({ job, start }: Running, account: AccountRecord | null, cwd: string | null): DoneEvent | null => {
    const { machineId } = job;
    if (!account || !canBeLent(account) || account.removedAt !== null || !account.enabled || account.status !== 'ready' || !read.machine(machineId)?.lending.accounts.includes(account.id) || accountKeyOf(account) !== start.accountKey) {
      return failed('auth', 'This account can not be used on that computer now');
    }
    if (cwd === null) return failed('process', 'The folder of this task is not ready on that computer');
    if (start.resume && !read.lentSession(machineId, start.sessionId)) return failed('session_lost', 'That computer no longer has this conversation');
    return null;
  };

  const work = async (turn: Running, pictures: TurnImage[], token: string): Promise<DoneEvent> => {
    const { ref, job, start, stop } = turn;
    const account = job.accountId === null ? null : read.account(job.accountId);
    const cwd = folderOf(ref);
    const problem = obstacle(turn, account, cwd);
    if (problem || !account || cwd === null) return problem ?? STOPPED;
    const earlier = start.resume ? read.lentSession(ref.machineId, start.sessionId) : null;
    let done: DoneEvent | null = null;
    let hadOutput = false;
    const events = providers[account.provider].run(
      {
        // Of this computer. That of the main could be the one of a turn here.
        turnId: newId(),
        account: forProvider(account),
        cwd,
        prompt: start.prompt,
        ...(pictures.length > 0 && { images: pictures }),
        instructions: start.instructions,
        access: start.access,
        isLent: true,
        repoDir: copies.placeOf(ref.machineId, job.projectId).repo,
        ...(start.isAutoReviewed && { isAutoReviewed: true }),
        ...(start.hasTodo && { hasTodo: true }),
        mcp: { url: mcpUrl(), token },
        env: platform.minimalEnv(worktreeEnv),
        signal: stop.signal,
        ...(earlier && { resumeRef: earlier.providerRef }),
        ...(start.model !== null && { model: start.model }),
        ...(start.effort !== null && { effort: start.effort }),
      },
      request => ask(turn, request),
    );
    for await (const event of events) {
      if (event.type === 'done') done = event;
      else if (!stop.signal.aborted) {
        hadOutput ||= event.type === 'text' || event.type === 'text_delta' || event.type === 'tool' || event.type === 'todo';
        pass(turn, event, account, cwd);
      }
    }
    done ??= failed('process', 'The agent stopped without a result');
    noteEnd(account.id, start.model, done, hadOutput);
    return done;
  };

  const finish = (turn: Running, done: DoneEvent): void => {
    turn.stop.abort();
    for (const answer of [...turn.asks.values()]) answer('deny');
    for (const { reject } of [...turn.tools.values()]) reject(new OrcError('expired', 'Your turn has ended'));
    for (const text of turn.texts.values()) text.ready += text.redactor.end();
    flushTexts(turn);
    const { list, isWaiting } = turn.todo.close();
    if (list && isWaiting) sendEvent(turn, list);
    turn.isOver = true;
    sendEvent(turn, { ...done, text: cut(redact(done.text), MAX_TEXT) } as LinkAgentEvent);
  };

  sessions.receive('turn.image', (machineId, { jobId, index, type, isLast, seq }, bytes) => {
    const ref = { machineId, jobId };
    const key = keyOf(ref);
    const job = read.remoteJob(machineId, jobId);
    if (!job || job.kind === 'check' || !bytes || (turns.get(key) && !turns.get(key)!.isOver)) return 'forbidden';
    const all = images.get(key) ?? [];
    const image = all[index] ?? { type, parts: [], bytes: 0, isWhole: false };
    if (index > all.length || image.isWhole || image.bytes + bytes.length > MAX_PICTURE_BYTES) return 'forbidden';
    image.parts.push(bytes);
    image.bytes += bytes.length;
    image.isWhole = isLast;
    all[index] = image;
    images.set(key, all);
    jobs.onOver(ref, () => images.delete(key));
    jobs.ack(ref, seq);
  });

  sessions.receive('turn.start', (machineId, start) => {
    const { jobId, sessionId, access, isAutoReviewed, seq } = start;
    const ref = { machineId, jobId };
    const key = keyOf(ref);
    const job = read.remoteJob(machineId, jobId);
    const pictures = images.get(key) ?? [];
    images.delete(key);
    if (!job || job.kind === 'check' || job.taskId === null || (turns.get(key) && !turns.get(key)!.isOver)) return 'forbidden';
    // No more than it was offered with.
    const isAllowed = access === 'read' || (job.kind === 'change' && (access === 'write' || job.isFull));
    if (!isAllowed || (isAutoReviewed && access !== 'write')) return 'forbidden';
    if (pictures.length !== start.images || pictures.some(({ isWhole }) => !isWhole)) return 'forbidden';
    const known = read.lentSession(machineId, sessionId);
    if (known && (known.projectId !== job.projectId || known.taskId !== job.taskId || known.accountId !== job.accountId)) return 'forbidden';

    const token = newAgentToken();
    const quiet = Promise.withResolvers<void>();
    const turn: Running = {
      ref, job, start, out: createOutbox(jobs, ref), stop: new AbortController(), isOver: false, quiet: quiet.promise, tokenHash: hashToken(token),
      asks: new Map(), tools: new Map(), toolTimes: [], texts: new Map(), textTimer: undefined, aliveAt: -Infinity, pictureBytes: 0,
      todo: paceTodo({
        write: list => sendEvent(turn, list),
        onError: error => log('error', 'The to-do list of an agent could not be passed on', describeError(error)),
        budget: TODO_BUDGET,
      }),
    };
    turns.set(key, turn);
    tokens.set(turn.tokenHash, turn);
    store.tx(w => w.updateRemoteJob(machineId, jobId, { turnId: start.turnId }));
    shown.started(ref, start.turnId);
    jobs.onOver(ref, () => {
      turn.stop.abort();
      if (turns.get(key) === turn) void turn.quiet.then(() => turns.get(key) === turn && turns.delete(key));
    });
    jobs.ack(ref, seq);
    const images_ = pictures.map(({ type, parts }) => ({ type, data: Buffer.concat(parts).toString('base64') }));
    const done = copies
      // The copy isn't deleted before this has ended.
      .use(machineId, job.projectId, async () => {
        let result: DoneEvent;
        try {
          result = turn.stop.signal.aborted ? STOPPED : await work(turn, images_, token);
        } catch (error) {
          log('error', 'An agent for another computer failed', describeError(error));
          result = failed('process', 'The agent could not go on. The log of that computer has the details');
        }
        finish(turn, result);
      })
      .catch(error => {
        log('warn', 'An agent for another computer could not start', describeError(error));
        if (!turn.isOver) finish(turn, failed('process', 'The agent could not start on that computer'));
      })
      .finally(() => {
        tokens.delete(turn.tokenHash);
        works.delete(done);
        quiet.resolve();
        onChange(machineId);
      });
    works.add(done);
  });

  /** For a word about a turn. One that is over by now is no fault, because both can cross on the way. */
  const toTurn = (machineId: Id, { jobId, turnId, seq }: { jobId: Id; turnId: Id; seq: number }, act: (turn: Running) => void): 'forbidden' | void => {
    if (read.remoteJob(machineId, jobId)?.kind === 'check') return 'forbidden';
    const turn = turns.get(keyOf({ machineId, jobId }));
    jobs.ack({ machineId, jobId }, seq);
    if (turn && !turn.isOver && turn.start.turnId === turnId) act(turn);
  };
  sessions.receive('turn.answer', (machineId, message) => {
    const { decision, refused, askId } = message;
    return toTurn(machineId, message, ({ asks }) => asks.get(askId)?.(decision === 'allow' ? 'allow' : refused === undefined ? 'deny' : { refused }));
  });
  sessions.receive('turn.toolResult', (machineId, message) => {
    const { requestId, ok, text } = message;
    return toTurn(machineId, message, ({ tools }) => {
      const call = tools.get(requestId);
      if (ok) return call?.resolve(text);
      const [, code = 'unavailable', said = text] = /^([a-z_]+): ([\s\S]*)$/.exec(text) ?? [];
      call?.reject(new OrcError(code as OrcError['code'], said));
    });
  });
  sessions.receive('turn.stop', (machineId, message) => toTurn(machineId, message, ({ stop }) => stop.abort()));

  return {
    accountFor: (machineId, { kind, accountKey }, isFull) => {
      const { lending } = read.machine(machineId)!;
      const account = read.accounts().find(one => canBeLent(one) && one.enabled && lending.accounts.includes(one.id) && accountKeyOf(one) === accountKey);
      if (!account || account.status !== 'ready') return { why: 'account' };
      if (kind === 'change' && !isFull && account.sandbox === 'needs_setup') return { why: 'sandbox' };
      // Its main counts what it gives away itself, and can't know what else this account does here.
      const { accounts } = read.schedulerInput(clock(), { leadSlots: 1, workerSlots: 1, resourceBlock: null });
      if ((accounts.get(account.id)?.running ?? 0) >= account.maxParallel) return { why: 'busy' };
      return { accountId: account.id };
    },
    isBusy: ref => turns.get(keyOf(ref))?.isOver === false,
    idle: async ({ machineId, jobId, projectId, taskId }) => {
      const mine = [...turns.values()].filter(
        ({ ref, job }) => ref.machineId === machineId && (jobId === undefined || ref.jobId === jobId) && (taskId === undefined || (job.taskId === taskId && job.projectId === projectId)),
      );
      for (const turn of mine) turn.stop.abort();
      await Promise.all(mine.map(({ quiet }) => quiet));
    },
    go: (ref, from) => turns.get(keyOf(ref))?.out.resume(from),
    cut: machineId => {
      for (const turn of turns.values()) if (turn.ref.machineId === machineId) turn.out.pause();
    },
    team,

    settled: async () => void (await Promise.allSettled(works)),
  };
};
