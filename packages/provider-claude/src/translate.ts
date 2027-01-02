import { isAbsolute, relative } from 'node:path';
import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { MCP_SERVER_NAME, skillOfPath, type AgentEvent, type CommandShell, type DoneEvent, type Ms, type QuotaWindow, type SeenPicture, type TodoStep, type TurnActivity, type TurnApprovalDetail, type TurnRequest } from '@orc/contracts';
import type { Redactor } from './redact.ts';
import type { ContextReading } from './context.ts';
import { modelNameOf } from './models.ts';
import { errorKindOf, reasonOf, type Failure } from './failure.ts';
import { describeWindow, fromRateLimit, fromUnix } from './quota.ts';
import { readTodos, TODO_TOOL } from './todo.ts';
import { TurnTokens } from './tokens.ts';
import { windowOf } from './window.ts';

const SUMMARY_LENGTH = 200;
const ALIVE_EVERY_MS = 1000;

export interface TranslatorOptions {
  request: Pick<TurnRequest, 'cwd' | 'account' | 'model'>;
  mergeQuota: (window: QuotaWindow) => QuotaWindow;
  /** Removes the secrets this turn knows. */
  redact: (text: string) => string;
  /** The same for live text, where a secret can be cut in two. Without it, live text is passed on as it is. */
  split?: Redactor['split'];
  /** The room of each model as reported before, for a turn that ends without a result. */
  windows?: Map<string, number>;
  /** For tests. */
  now?: () => Ms;
}

const WRITES = new Set(['Write', 'Edit', 'NotebookEdit']);
/** The path comes first in such a call. Without one by then it stays unknown. */
const MAX_PATH_SEARCH = 2000;
const PATH_INPUT = /"(?:file_path|notebook_path)"\s*:\s*("(?:[^"\\]|\\.)*")/;

const WHY_RETRY: Partial<Record<string, Extract<TurnActivity, { kind: 'retrying' }>['why']>> = { overloaded: 'overloaded', rate_limit: 'limit', server_error: 'server' };

/** Turns the SDK's messages into events. Knows nothing about processes, so it can be tested with plain objects. */
export class Translator {
  readonly #options: TranslatorOptions;
  /** Held back until the model has answered: before that there may be nothing to resume. */
  #sessionRef: string | null = null;
  #messageId = '';
  #messageCount = 0;
  /** Text blocks that were streamed and are not complete yet, in order. */
  #open: { key: string; messageId: string; text: string; held: string }[] = [];
  #blockCount = 0;
  readonly #calls = new Map<string, { name: string; input: unknown }>();
  /** The model said that a limit stopped it. Which one and until when comes in other messages. */
  #limited = false;
  /** The windows that are used up, by the name Claude gives them. `stops`: nothing paid takes over. */
  readonly #usedUp = new Map<string, { resetsAt: Ms | null; stops: boolean }>();
  #model: string | null;
  /** Of the start of the session, which can say "[1m]" where the answers don't. */
  #sessionModel: string | null = null;
  /** Of the last request, as its answer names it. */
  #answerModel: string | null = null;
  /** The model of the last answer that was reported. */
  #using: string | null = null;
  #aliveAt: Ms | null = null;
  #lastError: Failure | null = null;
  #result: SDKResultMessage | null = null;
  readonly #tokens = new TurnTokens();
  /** What Claude Code said about the conversation after its result. */
  #measured: ContextReading | null = null;
  #compactedAt: Ms | null = null;
  /** What the agent wrote down last in this turn. */
  #todo: TodoStep[] | null = null;
  /** What was last said about it, as JSON. Empty once it has written or used a tool since. */
  #activity = '';
  /** The file change that it is writing now: what of its input has come so far. Null once the file is known. */
  #writing: string | null = null;

  constructor(options: TranslatorOptions) {
    this.#options = options;
    this.#model = options.request.model?.toLowerCase() ?? null;
  }

  /** Claude Code would now wait for hours until the limit resets. The scheduler does that better. */
  waitsForLimit = false;

  /** Holds until the conversation goes on. */
  measured(reading: ContextReading): void {
    this.#measured = reading;
  }

  *accept(message: SDKMessage): Generator<AgentEvent> {
    let isSilent = message.type !== 'result';
    for (const event of this.#translate(message)) {
      isSilent = false;
      if (event.type === 'text_delta' || event.type === 'text' || event.type === 'tool') this.#activity = '';
      yield event;
    }
    if (isSilent) yield* this.#alive();
  }

  /** Something arrived that says nothing to the owner: thinking, half a tool call, a new attempt. */
  *#alive(): Generator<AgentEvent> {
    const now = (this.#options.now ?? Date.now)();
    if (this.#aliveAt !== null && Math.abs(now - this.#aliveAt) < ALIVE_EVERY_MS) return;
    this.#aliveAt = now;
    yield { type: 'alive' };
  }

  *#does(activity: TurnActivity): Generator<AgentEvent> {
    const text = JSON.stringify(activity);
    if (text === this.#activity) return;
    this.#activity = text;
    yield { type: 'activity', activity };
  }

  *#translate(message: SDKMessage): Generator<AgentEvent> {
    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') {
          this.#sessionRef = message.session_id;
          this.#sessionModel = message.model?.toLowerCase() ?? null;
          // "claude-opus-4-8[1m]" is the same model with a larger window.
          this.#model ??= message.model?.toLowerCase().replace(/\[.*$/, '') || null;
        }
        if (message.subtype === 'api_retry' && message.usage_limit) {
          this.#usedUp.set(message.usage_limit.rate_limit_type ?? '', { resetsAt: fromUnix(message.usage_limit.resets_at), stops: true });
          this.waitsForLimit = true;
        }
        if (message.subtype === 'api_retry') {
          const now = (this.#options.now ?? Date.now)();
          yield* this.#does({ kind: 'retrying', why: WHY_RETRY[message.error] ?? (message.error_status === null ? 'network' : 'other'), until: now + message.retry_delay_ms });
        }
        if (message.subtype === 'status' && message.status === 'compacting') yield* this.#does({ kind: 'compacting' });
        // What the last request read is gone. The next one says what is there now.
        if (message.subtype === 'compact_boundary') {
          this.#tokens.context = message.compact_metadata.post_tokens || null;
          this.#measured = null;
          this.#compactedAt = (this.#options.now ?? Date.now)();
        }
        return;

      case 'stream_event':
        if (message.parent_tool_use_id === null) yield* this.#stream(message.event);
        return;

      case 'assistant': {
        if (message.parent_tool_use_id !== null) return;
        if (message.error) {
          // Not something the agent said. It becomes the reason the turn ended.
          this.#lastError = { error: message.error, text: textOf(message.message.content) };
          if (message.error === 'rate_limit') this.#limited = true;
          return;
        }
        yield* this.#session();
        this.#lastError = null;
        this.#limited = false;
        this.#usedUp.clear();
        this.#measured = null;
        const messageId = message.message.id ?? message.uuid;
        this.#tokens.request(messageId, message.message.usage);
        this.#answerModel = message.message.model ?? this.#answerModel;
        yield* this.#reportModel();
        for (const block of message.message.content) {
          if (block.type === 'text') {
            yield { type: 'text', block: this.#complete(messageId, block.text), text: this.#options.redact(block.text) };
          } else if (block.type === 'tool_use') {
            const summary = this.#options.redact(summarize(block.name, block.input, this.#options.request.cwd));
            this.#calls.set(block.id, { name: block.name, input: block.input });
            yield { type: 'tool', callId: block.id, name: block.name, summary, phase: 'start' };
          }
        }
        return;
      }

      case 'user': {
        // A message that came late: the agent goes on after its answer. How that ends is what counts.
        if ('isReplay' in message) this.#result = null;
        const content: unknown = message.message.content;
        if (message.parent_tool_use_id !== null || !Array.isArray(content)) return;
        for (const block of content) {
          if (block?.type === 'tool_result') {
            const call = this.#calls.get(block.tool_use_id);
            this.#calls.delete(block.tool_use_id);
            const ok = block.is_error !== true;
            const output = !ok || SHELLS.has(call?.name ?? '') ? this.#options.redact(resultText(block.content)) : '';
            yield { type: 'tool', callId: block.tool_use_id, name: call?.name ?? 'unknown', summary: '', phase: 'end', ok, ...(ok && call?.name === 'Read' && whatWasRead(call.input, message.tool_use_result)), ...(ok && (call?.name === LOOK_TOOL || call?.name === VIDEO_TOOL) && pictureIn(block.content)), ...(output !== '' && { output }) };
            if (ok && call?.name === TODO_TOOL) {
              this.#todo = readTodos(message.tool_use_result, this.#options.redact) ?? this.#todo;
              yield* this.#todos();
            }
          }
        }
        return;
      }

      case 'rate_limit_event': {
        const info = message.rate_limit_info;
        // Paid extra usage lets requests go on after the plan's own limit.
        const stops = !info.isUsingOverage && !info.overageInUse;
        const name = info.rateLimitType ?? '';
        if (info.status === 'rejected') this.#usedUp.set(name, { resetsAt: fromUnix(info.resetsAt), stops });
        else this.#usedUp.delete(name);
        const window = fromRateLimit(info);
        if (window) yield { type: 'quota', windows: [this.#options.mergeQuota(window)] };
        return;
      }

      case 'result':
        this.#result = message;
        this.#tokens.result(message.usage);
        return;
    }
  }

  /** `crash` describes how the program ended, and only counts when there was no result. */
  done(interrupted: boolean, crash: string): DoneEvent {
    const result = this.#result;
    const { redact, request } = this.#options;
    const usage = this.#tokens.total();
    const spent = {
      // A failure can report a cost of 0, which would look like a session that started over.
      ...(result && result.total_cost_usd > 0 ? { sessionCostUsd: result.total_cost_usd } : {}),
      ...(usage && { usage }),
      ...this.#context(),
      ...(this.#compactedAt !== null && { compactedAt: this.#compactedAt }),
    };

    if (interrupted && !result) return { type: 'done', outcome: 'interrupted', text: 'The turn was stopped.', ...spent };
    if (result?.subtype === 'success' && !result.is_error) {
      return { type: 'done', outcome: 'ok', text: redact(result.result), ...spent };
    }
    const limit = this.#limit();
    if (limit) {
      const text = limit.model === null ? 'The usage limit of this account is reached.' : `The usage limit for ${limit.model} is reached.`;
      return { type: 'done', outcome: 'limit', ...limit, text, ...spent };
    }

    const said = result ? (result.subtype === 'success' ? result.result : result.errors.join('\n')) : crash;
    const failure: Failure = {
      text: (said || this.#lastError?.text || '').trim(),
      error: this.#lastError?.error,
      terminal: result?.terminal_reason,
      startup: result && 'startup_failure_reason' in result ? result.startup_failure_reason : undefined,
    };
    const kind = errorKindOf(failure);
    const reported = result || this.#lastError || kind !== 'other';
    return {
      type: 'done',
      outcome: 'error',
      kind: reported ? kind : 'process',
      text: redact(reasonOf(failure, kind, request.account.auth)),
      ...spent,
    };
  }

  #context(): Pick<DoneEvent, 'context'> {
    const { windows, request, redact } = this.#options;
    const key = `${request.account.id} ${this.#sessionModel}`;
    if (this.#measured) {
      // Can be less than the model has: Claude Code may keep a conversation smaller. A turn without an answer needs the same number.
      windows?.set(key, this.#measured.window);
      const clean = <T extends { name: string }>(named: T): T => ({ ...named, name: redact(named.name) });
      return { context: { ...this.#measured, parts: this.#measured.parts.map(part => ({ ...clean(part), ...(part.items && { items: part.items.map(clean) }) })) } };
    }
    const tokens = this.#tokens.context;
    if (tokens === undefined) return {};
    if (tokens === null) return { context: null };
    const reported = this.#result && windowOf(this.#result.modelUsage, this.#answerModel, this.#sessionModel);
    if (reported) windows?.set(key, reported);
    return { context: { used: tokens, window: reported || windows?.get(key) || null } };
  }

  /** The window that opens last decides. When two open together, the one of the whole account. */
  #limit(): { resetsAt: Ms | null; model: string | null } | null {
    const windows = [...this.#usedUp].map(([name, window]) => ({ ...window, model: this.#stoppedModel(name) }));
    if (!this.#limited && !windows.some(({ stops }) => stops)) return null;
    const [last] = windows.sort((a, b) => (b.resetsAt ?? 0) - (a.resetsAt ?? 0) || Number(a.model !== null) - Number(b.model !== null));
    return { resetsAt: last?.resetsAt ?? null, model: last?.model ?? null };
  }

  /**
   * Some windows count one model without naming it, such as `seven_day_overage_included`. Then it is
   * the model of this turn: with another name the same turn would be tried again at once.
   */
  #stoppedModel(name: string): string | null {
    if (name === '' || name === 'overage') return null;
    const { model } = describeWindow(name);
    return model === null || this.#model === null || this.#model.includes(model) ? model : this.#model;
  }

  *#session(): Generator<AgentEvent> {
    if (this.#sessionRef === null) return;
    yield { type: 'session', ref: this.#sessionRef };
    this.#sessionRef = null;
  }

  /** What answers can be another model than was asked for, such as when that one is overloaded. */
  *#reportModel(): Generator<AgentEvent> {
    const model = this.#answerModel?.slice(0, 100);
    // Claude Code itself writes some answers, and names them '<synthetic>'.
    if (!model || model.startsWith('<') || model === this.#using) return;
    this.#using = model;
    const modelName = modelNameOf(model);
    yield { type: 'using', model, ...(modelName !== null && { modelName }) };
  }

  *#todos(): Generator<AgentEvent> {
    const usage = this.#tokens.total();
    if (this.#todo) yield { type: 'todo', steps: this.#todo, ...(usage && { usage }) };
  }

  *#stream(event: Extract<SDKMessage, { type: 'stream_event' }>['event']): Generator<AgentEvent> {
    yield* this.#session();
    if (event.type === 'message_start') {
      this.#messageCount += 1;
      this.#messageId = event.message.id ?? `message-${this.#messageCount}`;
      this.#tokens.request(this.#messageId, event.message.usage);
      this.#answerModel = event.message.model ?? this.#answerModel;
      yield* this.#reportModel();
    } else if (event.type === 'content_block_start') {
      const { content_block: block } = event;
      this.#writing = null;
      if (block.type === 'thinking' || block.type === 'redacted_thinking') yield* this.#does({ kind: 'thinking' });
      if (block.type === 'tool_use' && WRITES.has(block.name)) {
        this.#writing = '';
        yield* this.#does({ kind: 'writing', file: null });
      }
    } else if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta') {
      yield* this.#does({ kind: 'thinking' });
    } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta' && this.#writing !== null) {
      this.#writing += event.delta.partial_json;
      const path = PATH_INPUT.exec(this.#writing)?.[1];
      if (path) yield* this.#does({ kind: 'writing', file: this.#options.redact(shorten(JSON.parse(path) as string, this.#options.request.cwd)) });
      if (path || this.#writing.length > MAX_PATH_SEARCH) this.#writing = null;
    } else if (event.type === 'message_delta') {
      this.#tokens.request(this.#messageId, event.usage);
      yield* this.#todos();
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const key = `${this.#messageId}:${event.index}`;
      let block = this.#open.find(open => open.key === key);
      if (!block) {
        block = { key, messageId: this.#messageId, text: '', held: '' };
        this.#open.push(block);
      }
      block.text += event.delta.text;
      const { ready, rest } = this.#options.split?.(block.held + event.delta.text) ?? { ready: event.delta.text, rest: '' };
      // If the block ends here, its complete text brings the rest.
      block.held = rest;
      if (ready) yield { type: 'text_delta', block: key, text: ready };
    }
  }

  /**
   * The key of the streamed block this text completes. Complete messages don't say which block
   * they are, and blank ones can be left out, so the text itself decides before the order does.
   */
  #complete(messageId: string, text: string): string {
    const candidates = this.#open.filter(open => open.messageId === messageId);
    const match = candidates.find(open => open.text === text) ?? candidates[0];
    if (!match) return `${messageId}:full-${(this.#blockCount += 1)}`;
    this.#open = this.#open.filter(open => open !== match);
    return match.key;
  }
}

const textOf = (content: readonly { type: string }[]): string =>
  content.map(block => ('text' in block && typeof block.text === 'string' ? block.text : '')).join('');

/** What the model was given back for a call. */
const resultText = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? textOf(content) : '');

const record = (input: unknown): Record<string, unknown> => (typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {});
const string = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * What the owner wants to know of a file that was read: a picture, as Claude Code passed it to the model, or the
 * instructions of a skill. Its own skill tool is switched off (`skills` in session.ts), so reading them is the way to use one.
 */
const whatWasRead = (input: unknown, output: unknown): { picture?: SeenPicture; skills?: string[] } => {
  const { type, file } = record(output);
  const data = type === 'image' ? string(record(file).base64) : '';
  const skill = skillOfPath(string(record(input).file_path));
  return { ...(data !== '' && { picture: { data } }), ...(skill !== null && { skills: [skill] }) };
};

/** The tools of MINION that answer with pictures, of which the chat shows the first. */
const LOOK_TOOL = `mcp__${MCP_SERVER_NAME}__look_at_page`;
const VIDEO_TOOL = `mcp__${MCP_SERVER_NAME}__see_video`;

const pictureIn = (content: unknown): { picture?: SeenPicture } => {
  const image = Array.isArray(content) ? content.map(record).find(({ type }) => type === 'image') : undefined;
  const data = string(record(image?.source).data);
  return data === '' ? {} : { picture: { data } };
};

const shorten = (path: string, cwd: string): string => {
  const inside = isAbsolute(path) ? relative(cwd, path) : path;
  return inside === '' ? '.' : inside.startsWith('..') || isAbsolute(inside) ? path : inside.replaceAll('\\', '/');
};

/** One line for the chat: the command, file or pattern. */
export const summarize = (tool: string, input: unknown, cwd: string): string => {
  const args = record(input);
  const path = string(args.file_path) || string(args.notebook_path);
  const line = (string(args.command) || (path && shorten(path, cwd)) || string(args.pattern) || string(args.query) || string(args.url) || (tool === LOOK_TOOL && string(args.address)) || (tool === VIDEO_TOOL && [string(args.from), string(args.to)].filter(Boolean).join(' – ')) || '').trim().split(/\r?\n/, 1)[0] ?? '';
  return line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH - 1)}…` : line;
};

const lines = (sign: string, text: unknown): string =>
  string(text) === ''
    ? ''
    : string(text)
        .split('\n')
        .map(line => `${sign}${line}`)
        .join('\n');

const SHELLS = new Map<string, CommandShell>([['Bash', 'bash'], ['PowerShell', 'powershell']]);
/** Anything else changes what the command may do, such as `dangerouslyDisableSandbox`, or is new and unknown. */
const PLAIN_COMMAND = new Set(['command', 'description', 'timeout', 'run_in_background']);

/** What the owner sees when asked for permission. `cwd` is where the shell is now, null when that isn't known. */
export const approvalDetail = (tool: string, input: unknown, cwd: string | null): TurnApprovalDetail => {
  const args = record(input);
  const shell = SHELLS.get(tool);
  if (shell && typeof args.command === 'string') {
    const isPlain = cwd !== null && Object.keys(args).every(name => PLAIN_COMMAND.has(name));
    const says = string(args.description);
    return { kind: 'command', command: args.command, cwd, ...(isPlain ? { shell } : {}), ...(says ? { says } : {}) };
  }
  const path = string(args.file_path) || string(args.notebook_path);
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool) && path) {
    const diff = [lines('-', args.old_string), lines('+', args.new_string ?? args.content ?? args.new_source)].filter(Boolean).join('\n');
    return { kind: 'file_change', files: [{ path, diff: diff || null }] };
  }
  return { kind: 'tool', name: tool, input };
};
