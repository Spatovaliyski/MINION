import { query, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { OrcError, type AgentEvent, type Approve, type CheckCommand, type DoneEvent, type Log, type Ms, type Platform, type QuotaWindow, type TurnApprovalDetail, type TurnRequest } from '@orc/contracts';
import { readContext, type ContextReading } from './context.ts';
import { Inbox } from './inbox.ts';
import { Redactor } from './redact.ts';
import { turnOptions } from './session.ts';
import { createChild, type Child } from './spawn.ts';
import { Translator } from './translate.ts';

export interface Timing {
  /** From the start to the first sign of life. The first run of a new version took 17 s on Windows. */
  startMs: Ms;
  /** After the result, Claude Code saves the session and exits by itself. */
  settleMs: Ms;
  /** For a clean exit after a stop, before the whole tree is ended. */
  stopMs: Ms;
  /** For saying what fills the conversation, after the result. It takes a few milliseconds, and the next turn waits for it. */
  contextMs: Ms;
}
export const DEFAULT_TIMING: Timing = { startMs: 120_000, settleMs: 10_000, stopMs: 1500, contextMs: 1000 };

/** What a start needs, and what can go wrong before one. */
export interface Prepared {
  exe: string;
  env: Record<string, string>;
  apiKey: string | null;
}

/**
 * Not a plain text: pictures need a message of their own, and the SDK would close the program's input at the
 * result. It stays open until `held`, so that the program can still be asked something then.
 */
const promptOf = ({ prompt, images = [] }: TurnRequest, held: Promise<void>): AsyncIterable<SDKUserMessage> => {
  const pictures = images.map(({ type, data }) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: type, data } }));
  return (async function* () {
    yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text: prompt }, ...pictures] } };
    await held;
  })();
};

export interface TurnContext {
  platform: Platform;
  log: Log;
  timing: Timing;
  commandSandbox: boolean;
  /** Context windows Claude Code has reported, for turns that end without saying. */
  windows: Map<string, number>;
  dataDir: string;
  /** For the temporary files of this account. */
  tempDir: string;
  checkCommand: CheckCommand;
  prepare(request: TurnRequest): Promise<Prepared>;
  mergeQuota(window: QuotaWindow): QuotaWindow;
  /** Asks a running session. Null when it doesn't say. */
  readUsage(session: Query): Promise<QuotaWindow[] | null>;
  /** Makes the turn known to `dispose`. Returns the function that forgets it. */
  register(stop: () => Promise<void>): () => void;
}

/** How much of its limits an account has used changes with every turn, and nobody else may ask while one runs. */
const USAGE_EVERY_MS = 5 * 60_000;

type Incoming = SDKMessage | { type: 'usage'; windows: QuotaWindow[] } | { type: 'context'; reading: ContextReading };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function* runTurn(context: TurnContext, request: TurnRequest, approve: Approve): AsyncGenerator<AgentEvent> {
  const { timing } = context;
  const redactor = new Redactor();
  if (request.mcp) redactor.add(request.mcp.token);
  const redact = redactor.clean;
  const translator = new Translator({ request, mergeQuota: context.mergeQuota, redact, split: redactor.split, windows: context.windows });
  // Questions are stored too. The secrets have no characters that JSON would change.
  const ask: Approve = question => {
    const text = JSON.stringify(question.detail);
    const detail: TurnApprovalDetail = JSON.parse(redact(text));
    // The text shown is no longer the one that runs.
    if (detail.kind === 'command' && redact(text) !== text) delete detail.shell;
    return approve({ ...question, title: redact(question.title), detail });
  };

  const inbox = new Inbox<Incoming>();
  const abort = new AbortController();
  let child: Child | null = null;
  let session: Query | null = null;
  let interrupted = false;
  let crash = '';
  let timer: NodeJS.Timeout | undefined;
  const input = Promise.withResolvers<void>();

  /** Ends the program although it hasn't finished. The events read so far are still delivered. */
  const halt = async (graceMs: Ms) => {
    abort.abort();
    if (child && graceMs > 0) await Promise.race([child.exited(), new Promise(resolve => setTimeout(resolve, graceMs))]);
    await child?.kill();
    inbox.close();
  };
  let stopping: Promise<void> | null = null;
  const stop = () => {
    interrupted = true;
    return (stopping ??= halt(timing.stopMs));
  };
  const onAbort = () => void stop();

  const askUsage = async (stream: Query) => {
    // A nicety: when it fails, the turn goes on and the last known numbers stay.
    const windows = await context.readUsage(stream).catch(() => null);
    if (windows && windows.length > 0) inbox.push({ type: 'usage', windows });
  };

  /** From what Claude Code has at hand: `summary` counts nothing at Anthropic. Without an answer the total is still known. */
  const askContext = async (stream: Query) => {
    let limit: NodeJS.Timeout | undefined;
    const late = new Promise<null>(resolve => (limit = setTimeout(() => resolve(null), timing.contextMs)));
    const answer = await Promise.race([stream.getContextUsage({ detail: 'summary' }).catch(() => null), late]);
    clearTimeout(limit);
    const reading = readContext(answer, request.cwd);
    if (reading) inbox.push({ type: 'context', reading });
  };

  const read = async (stream: Query) => {
    let finished = false;
    let hasAnswered = false;
    let askedAt = -Infinity;
    try {
      for await (const message of stream) {
        if (!finished) clearTimeout(timer);
        // A result that only comes because of the stop says nothing about the work.
        if (message.type === 'result' && interrupted) continue;
        inbox.push(message);
        if (message.type === 'assistant' && !message.error && message.parent_tool_use_id === null) hasAnswered = true;
        // Only once the model has answered. Before that the login may not even work.
        if (message.type === 'assistant' && !message.error && performance.now() - askedAt > USAGE_EVERY_MS) {
          askedAt = performance.now();
          void askUsage(stream);
        }
        if (message.type !== 'result' || finished) continue;
        finished = true;
        // Not extended by later messages, or a talkative program would never end.
        timer = setTimeout(() => void halt(0), timing.settleMs);
        // Not awaited, because the answer comes through this same loop.
        void (hasAnswered ? askContext(stream) : Promise.resolve()).finally(input.resolve);
      }
    } catch (error) {
      crash ||= messageOf(error);
    } finally {
      input.resolve();
      clearTimeout(timer);
      inbox.close();
    }
  };

  const unregister = context.register(stop);
  request.signal.addEventListener('abort', onAbort, { once: true });
  if (request.signal.aborted) onAbort();

  let failed: DoneEvent | null = null;
  try {
    // The lookup can take a while, and a stop must not wait for it.
    const stoppedEarly = new Promise<null>(resolve => {
      if (abort.signal.aborted) resolve(null);
      abort.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    const prepared = interrupted ? null : await Promise.race([context.prepare(request), stoppedEarly]);
    if (prepared && !interrupted) {
      const { exe, env, apiKey } = prepared;
      redactor.add(apiKey);
      child = createChild(context, exe, request.cwd, { kind: 'claude', accountId: request.account.id, turnId: request.turnId });
      timer = setTimeout(() => {
        crash = 'Claude Code did not start in time.';
        void halt(0);
      }, timing.startMs);
      session = query({
        prompt: promptOf(request, input.promise),
        options: turnOptions({ exe, env, child, request, approve: ask, abort, commandSandbox: context.commandSandbox, dataDir: context.dataDir, tempDir: context.tempDir, checkCommand: context.checkCommand }),
      });
      void read(session);

      for (let message = await inbox.next(); message; message = await inbox.next()) {
        if (message.type === 'usage') yield { type: 'quota', windows: message.windows };
        else if (message.type === 'context') translator.measured(message.reading);
        else yield* translator.accept(message);
        if (translator.waitsForLimit) await halt(0);
      }
    }
  } catch (error) {
    const kind = error instanceof OrcError && error.code === 'unauthorized' ? 'auth' : 'process';
    failed = { type: 'done', outcome: 'error', kind, text: redact(messageOf(error)) };
  } finally {
    // Also reached when the reader stops early. Whatever the agent left running ends here.
    clearTimeout(timer);
    request.signal.removeEventListener('abort', onAbort);
    abort.abort();
    session?.close();
    await stopping;
    await child?.kill();
    unregister();
  }

  if (interrupted) failed = null;
  yield failed ?? translator.done(interrupted, [crash, child?.stderr()].filter(Boolean).join('\n'));
}
