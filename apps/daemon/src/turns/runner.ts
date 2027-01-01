import { isDeepStrictEqual } from 'node:util';
import { startFailure } from '@orc/core';
import { worktreeEnv } from '@orc/git';
import {
  agentRoleOf,
  MAX_SKILLS_USED,
  OrcError,
  TURN_SILENCE_MS,
  type AgentEvent,
  type DoneEvent,
  type ErrorKind,
  type Id,
  type Ms,
  type PictureRecord,

  type SessionRecord,
  type TurnAccess,
  type TurnOutcome,
  type Writer,
} from '@orc/contracts';
import { hashToken, newAgentToken } from '../access/tokens.ts';
import type { Core } from '../core.ts';
import { emitAccount, emitIn, emitQuota, emitSession, need } from '../emit.ts';
import { describeError } from '../log.ts';
import type { Pictures } from '../pictures/pictures.ts';
import type { PlaceOf, TurnProviders } from '../places.ts';
import { redact, redactDeep } from '../redact.ts';
import type { Approvals } from './approvals.ts';
import { applyToAccount, turnCost } from './outcome.ts';
import { watchSilence } from './silence.ts';
import type { TextStream, TurnTexts } from './texts.ts';
import { openTurnTodo, type TurnTodo } from './todos.ts';

const MAX_REASON = 2000;
/** Turns that shared a program end within moments of each other, but in any order. */
const SHARED_END_MS = 10_000;
const UNKNOWN_CONTEXT = { used: null, window: null };

export interface TurnEnd {
  turnId: Id;
  session: SessionRecord;
  outcome: TurnOutcome;
  errorKind: ErrorKind | null;
  /**
   * Who wanted an interruption. `asked`: the owner, a message that interrupts, or an orderly stop
   * of the app. `shared`: another turn on this account was stopped, and that took the program both
   * used down. `danger`: it tried too many dangerous commands. Null for an interruption that nobody asked for, and for every other outcome.
   */
  stoppedBy: 'asked' | 'shared' | 'danger' | null;
  /** Null when it ended ok. */
  reason: string | null;
  retryAfterMs: number | null;
  /** The final answer of a turn that ended ok. `block` when the transcript already has it as text. */
  answer: { text: string; block: string | null } | null;
}

export interface TurnPlan {
  sessionId: Id;
  prompt: string;
  messageIds: Id[];
  /** Go with the prompt, which numbers them in this order. */
  pictures?: PictureRecord[] | undefined;
  /** Left out ones that the prompt mentions. */
  lostPictures?: PictureRecord[] | undefined;
  instructions: string;
  cwd: string;
  access: TurnAccess;
  /** As in `TurnRequest`. */
  isAutoReviewed?: boolean;
  /** As in `TurnRequest`. */
  isDirect?: boolean;
  model: string | null;
  effort?: string | undefined;
  /** Runs in the transaction that ends the turn, so its consequences can't get lost in a crash. */
  onEnd(w: Writer, end: TurnEnd, at: Ms): void;
}

const MINUTE = 60_000;
const durationText = (ms: Ms): string => {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  return minutes === 1 ? 'a minute' : `${minutes} minutes`;
};

interface Active {
  turnId: Id;
  sessionId: Id;
  accountId: Id;
  /** The helper it runs on. What it says of its account is about the one there, and that is none of this computer's own. */
  machineId: Id | null;
  stop: AbortController;
  /** Why it was told to stop. The first reason stands. */
  stopping: { why: 'asked' | 'silent' | 'danger'; reason: string } | null;
  finished: Promise<void>;
}

export interface Runner {
  /**
   * Stores the turn as running, in the caller's transaction. Call what it returns after the
   * commit: that starts the agent.
   */
  begin(w: Writer, plan: TurnPlan): () => void;
  /** False when this session has no running turn. The turn's end is stored later. */
  stop(sessionId: Id, reason: string): boolean;
  /** For shutdown. Waits until every turn has ended and is stored. */
  stopAll(reason: string): Promise<void>;
  active(): number;
}


export interface RunnerParts {
  core: Core;
  /** A turn of a task runs on the computer that has the task, every other one here. */
  providersOn: PlaceOf<TurnProviders>;
  texts: TextStream;
  approvals: Approvals;
  pictures: Pick<Pictures, 'images' | 'turnEnded' | 'copySeen'>;
  /** Known only once the server listens. */
  mcpUrl(): string;
  /** The number of running turns has changed. */
  onCount(count: number): void;
  /** For tests. */
  silenceMs?: Ms;
}

const noteSkills = (w: Writer, sessionId: Id, used: readonly string[], at: Ms): void => {
  const { skills } = need(w.session(sessionId), 'session');
  const all = [...new Set([...skills, ...used.map(redact)])].slice(0, MAX_SKILLS_USED);
  if (all.length === skills.length) return;
  w.updateSession(sessionId, { skills: all });
  emitSession(w, sessionId, at);
};

const sentBy = ({ pictures = [], lostPictures = [] }: TurnPlan) => ({ attached: pictures, lost: lostPictures });

/** Runs one agent turn from stored prompt to stored outcome. It knows nothing about leads or tasks. */
export const createRunner = ({ core, providersOn, texts, approvals, pictures, mcpUrl, onCount, silenceMs = TURN_SILENCE_MS }: RunnerParts): Runner => {
  const { store, platform, clock, newId, log } = core;
  const running = new Map<Id, Active>();
  /** When a turn that was told to stop last ended, by account. */
  const lastStopped = new Map<Id, number>();

  const stop = (active: Active, why: 'asked' | 'silent' | 'danger', reason: string): void => {
    active.stopping ??= { why, reason };
    active.stop.abort();
  };

  /** Codex runs all turns of an account in one program, and sometimes only ending that stops one of them. */
  const wasShared = ({ turnId, accountId, machineId }: Active): boolean =>
    machineId === null &&
    (performance.now() - (lastStopped.get(accountId) ?? -Infinity) < SHARED_END_MS ||
      [...running.values()].some(other => other.turnId !== turnId && other.accountId === accountId && other.machineId === null && other.stop.signal.aborted));

  const finish = (plan: TurnPlan, active: Active, done: DoneEvent, text: TurnTexts, todo: TurnTodo, hadOutput: boolean): void => {
    const { turnId, stopping } = active;
    const said = redact(done.text).trim();
    const outcome = done.outcome;
    const errorKind = done.outcome === 'error' ? done.kind : null;
    const why =
      errorKind === 'auth'
        ? `"${need(store.read.account(active.accountId), 'account').alias}" is no longer signed in${active.machineId === null ? '. Sign in again in the settings' : ' on the computer that worked on this. Sign in again there'}. The provider said: ${said || 'nothing'}`
        : (outcome === 'interrupted' && stopping?.reason) || said || 'No reason was given';
    const reason = outcome === 'ok' ? null : why.slice(0, MAX_REASON);
    const stoppedBy = outcome !== 'interrupted' ? null : stopping?.why === 'asked' || stopping?.why === 'danger' ? stopping.why : wasShared(active) ? 'shared' : null;
    const last = text.done.findLast(block => block.text.trim() !== '');
    const same = text.done.findLast(block => block.text.trim() === said);
    const answer =
      outcome !== 'ok' ? null
      : said !== '' ? { text: same?.text ?? said, block: same?.block ?? null }
      : last ? { text: last.text, block: last.block }
      : null;

    store.tx(w => {
      const at = clock();
      const session = need(w.session(plan.sessionId), 'session');
      text.close(w, at);
      todo.close(w, outcome, at);
      approvals.expireTurn(w, turnId, at);
      const costUsd = done.sessionCostUsd === undefined ? undefined : turnCost(session.costTotalUsd, done.sessionCostUsd);
      // A turn that was cut short leaves what it could not tell: the number, or only the room, which Claude Code names at
      // the end. After one that ended well, or summed the chat up to an unknown size, the old number is wrong.
      const reported =
        done.context === null ? UNKNOWN_CONTEXT
        : outcome === 'ok' ? (done.context ?? UNKNOWN_CONTEXT)
        : done.context && { used: done.context.used, window: done.context.window ?? session.context?.window ?? null };
      const compactedAt = done.compactedAt ?? session.context?.compactedAt;
      const context = reported && { ...redactDeep(reported), ...(reported.used !== null && { at }), ...(compactedAt !== undefined && { compactedAt }) };
      const returned = w.endTurn(turnId, {
        outcome,
        at,
        ...(errorKind && { errorKind }),
        ...(reason !== null && { reason }),
        ...(costUsd !== undefined && { costUsd }),
        ...(done.usage && { usage: done.usage }),
      });
      w.updateSession(session.id, { tokenHash: null, ...(context && { context }), ...(done.sessionCostUsd !== undefined && { costTotalUsd: done.sessionCostUsd }) });
      // `turn.ended` says nothing about this.
      if (context && !isDeepStrictEqual(context, session.context)) emitSession(w, session.id, at);
      if (returned.length > 0) emitIn(w, session, at, 'message.delivered', { messageIds: returned, turnId: null });
      const sent = sentBy(plan);
      if (sent.attached.length + sent.lost.length > 0) pictures.turnEnded(w, session, sent, { outcome, errorKind, reason, hadOutput }, at);
      if (active.machineId === null) {
        applyToAccount(w, session.accountId, done, reason, at);
        const failed = startFailure({ outcome, errorKind, reason, hadOutput });
        if (failed) w.countStartFailure(session.accountId, plan.model, { ...failed, at });
        else if (hadOutput || outcome === 'ok') w.clearStartFailures(session.accountId, plan.model);
      }
      emitIn(w, session, at, 'turn.ended', {
        turnId,
        sessionId: session.id,
        outcome,
        ...(errorKind && { errorKind }),
        ...(reason !== null && { reason }),
        ...(costUsd !== undefined && { costUsd }),
      });
      emitAccount(w, session.accountId, at);
      const retryAfterMs = (done.outcome === 'error' && done.retryAfterMs) || null;
      plan.onEnd(w, { turnId, session: need(w.session(session.id), 'session'), outcome, errorKind, stoppedBy, reason, retryAfterMs, answer }, at);
    });
  };

  const run = async (plan: TurnPlan, providers: TurnProviders, turnId: Id, token: string, active: Active): Promise<void> => {
    const session = need(store.read.session(plan.sessionId), 'session');
    const account = need(store.read.account(session.accountId), 'account');
    const text = texts.open({ turnId, session });
    const todo = openTurnTodo({ store, clock, turnId, session, onError: error => log('error', 'The to-do list of an agent could not be stored', { turnId, ...describeError(error) }) });
    const over = new AbortController();
    const silence = watchSilence(silenceMs, () =>
      stop(active, 'silent', `The agent gave no sign of life for ${durationText(silenceMs)}, so it was stopped`),
    );
    const openTools = new Map<string, () => void>();
    let hadOutput = false;
    /**
     * From the first sign of an answer the conversation has what the turn sent. Noted at once: when
     * MINION is stopped before the turn ends, the pictures would go to the agent a second time.
     */
    const answered = () => {
      if (hadOutput) return;
      hadOutput = true;
      const { attached, lost } = sentBy(plan);
      const ids = [...attached, ...lost].map(picture => picture.id);
      if (ids.length > 0) store.tx(w => w.picturesGiven(ids, session.id));
    };

    const handle = (event: Exclude<AgentEvent, DoneEvent>): void => {
      const at = clock();
      silence.heard();
      switch (event.type) {
        case 'session':
          store.tx(w => w.updateSession(session.id, { providerRef: event.ref }));
          return;
        case 'using': {
          const { type: _, ...reported } = event;
          store.tx(w => {
            if (w.reportSetup(turnId, reported)) emitSession(w, session.id, at);
          });
          return;
        }
        case 'text_delta':
          answered();
          return text.delta(event.block, event.text);
        case 'text':
          answered();
          return text.whole(event.block, event.text);
        case 'tool': {
          text.flush();
          const { callId, name, phase, ok } = event;
          answered();
          if (phase === 'end') openTools.get(callId)?.();
          else if (!openTools.has(callId)) openTools.set(callId, silence.hold());
          const summary = redact(event.summary);
          const picture = event.picture && pictures.copySeen(event.picture, { cwd: plan.cwd, account });
          store.tx(w => {
            if (picture) w.saveSeenPicture({ ...picture, projectId: session.projectId, sessionId: session.id, createdAt: at });
            emitIn(w, session, at, 'turn.tool', { turnId, callId, name, summary, phase, ...(ok !== undefined && { ok }), ...(picture && { picture }) });
            if (event.skills) noteSkills(w, session.id, event.skills, at);
          });
          return;
        }
        case 'todo':
          answered();
          return todo.heard(event);
        case 'quota':
          // `tasksThere.ts` keeps it with the account on that computer.
          if (active.machineId !== null) return;
          store.tx(w => {
            w.saveQuota(account.id, event.windows.map(window => ({ ...window, observedAt: at, source: 'turn' })));
            emitQuota(w, account.id, at);
          });
          return;
      }
    };

    let done: DoneEvent | null = null;
    try {
      const { id, provider, auth, homeDir } = account;
      const events = providers[provider].run(
        {
          turnId,
          account: { id, provider, auth, homeDir },
          cwd: plan.cwd,
          prompt: plan.prompt,
          ...(plan.pictures?.length && { images: pictures.images(plan.pictures) }),
          instructions: plan.instructions,
          access: plan.access,
          ...(plan.isAutoReviewed && { isAutoReviewed: true }),
          ...(plan.isDirect && { isDirect: true }),
          // Not for the Manager, whose plan is the board. Every request would carry the tool.
          ...(agentRoleOf(session) !== 'lead' && need(store.read.project(session.projectId), 'project').agentTodos && { hasTodo: true }),
          mcp: { url: mcpUrl(), token },
          env: platform.minimalEnv(worktreeEnv),
          signal: active.stop.signal,
          ...(session.providerRef !== null && { resumeRef: session.providerRef }),
          ...(plan.model !== null && { model: plan.model }),
          ...(plan.effort !== undefined && { effort: plan.effort }),
        },
        request => {
          text.flush();
          const answered = silence.hold();
          return approvals
            .request({ turnId, taskId: session.taskId, session, access: plan.access, cwd: plan.cwd, ...(active.machineId !== null && { machineId: active.machineId }), signal: AbortSignal.any([active.stop.signal, over.signal]), stop: reason => stop(active, 'danger', reason) }, request)
            .finally(answered);
        },
      );
      for await (const event of events) {
        if (event.type === 'done') done = event;
        else handle(event);
      }
    } catch (error) {
      // An adapter never throws, so this is our own failure, most likely the database.
      log('error', 'A turn failed inside MINION', { turnId, ...describeError(error) });
      active.stop.abort();
      done = { type: 'done', outcome: 'error', kind: 'other', text: 'MINION could not go on with this turn. Its log has the details' };
    }
    silence.stop();
    over.abort();
    done ??= { type: 'done', outcome: 'error', kind: 'process', text: 'The agent stopped without a result' };
    // Nobody wanted this interruption: the agent hung, and that is a failure.
    if (done.outcome === 'interrupted' && active.stopping?.why === 'silent') done = { ...done, outcome: 'error', kind: 'process', text: active.stopping.reason };
    finish(plan, active, done, text, todo, hadOutput);
  };

  return {
    begin: (w, plan) => {
      const at = clock();
      const turnId = newId();
      const token = newAgentToken();
      const session = need(w.session(plan.sessionId), 'session');
      if ([...running.values()].some(active => active.sessionId === session.id)) throw new OrcError('busy', 'This agent is already working');
      const { taskId, accountId } = session;
      const machineId = taskId === null ? null : need(w.task(taskId), 'task').machineId;
      // Before the turn is stored: one that nobody can run never began.
      const providers = providersOn(machineId);
      w.updateSession(session.id, { tokenHash: hashToken(token) });
      const setup = { model: plan.model, effort: plan.effort ?? null };
      w.startTurn({ id: turnId, sessionId: session.id, prompt: plan.prompt, setup, startedAt: at, messageIds: plan.messageIds, ...(machineId !== null && { machineId }) });
      emitIn(w, session, at, 'turn.started', { turnId, sessionId: session.id, taskId, accountId, messageIds: plan.messageIds, setup });
      if (plan.messageIds.length > 0) emitIn(w, session, at, 'message.delivered', { messageIds: plan.messageIds, turnId });
      emitAccount(w, accountId, at);

      return () => {
        const active: Active = { turnId, sessionId: session.id, accountId, machineId, stop: new AbortController(), stopping: null, finished: Promise.resolve() };
        running.set(turnId, active);
        onCount(running.size);
        active.finished = run(plan, providers, turnId, token, active)
          // The turn stays `running` in the database. The next start of the app ends it.
          .catch((error: unknown) => log('error', 'The end of a turn could not be stored', { turnId, ...describeError(error) }))
          .finally(() => {
            running.delete(turnId);
            if (active.stop.signal.aborted && machineId === null) lastStopped.set(accountId, performance.now());
            onCount(running.size);
          });
      };
    },
    stop: (sessionId, reason) => {
      const active = [...running.values()].find(turn => turn.sessionId === sessionId);
      if (!active) return false;
      stop(active, 'asked', reason);
      return true;
    },
    stopAll: async reason => {
      const all = [...running.values()];
      for (const active of all) stop(active, 'asked', reason);
      await Promise.all(all.map(active => active.finished));
    },
    active: () => running.size,
  };
};
