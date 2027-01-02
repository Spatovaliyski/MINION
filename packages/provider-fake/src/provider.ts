import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  MCP_SERVER_NAME,
  OrcError,
  type AgentEvent,
  type AgentRole,
  type Approve,
  type CheckCommand,
  type Clock,
  type CommandToCheck,
  type ContextPart,
  type CreateProvider,
  type DoneEvent,
  type Id,
  type Identity,
  type IsHarmless,
  type Log,
  type Passed,
  type ModelInfo,
  type ProviderAccount,
  type ProviderAdapter,
  type ProviderId,
  type QuotaWindow,
  type SandboxCheck,
  type SandboxState,
  type SignIn,
  type SignInMethod,
  type TodoStep,
  type TokenUse,
  type TurnApprovalDetail,
  type TurnRequest,
} from '@orc/contracts';
import { openMcp, type McpSession } from './mcp-client.ts';
import { sampleModels } from './models.ts';
import type { FakeContext, FakeMatch, FakeScript, FakeStep, FakeWindow } from './script.ts';

export interface FakeProviderOptions {
  provider: ProviderId;
  /** The first one that matches and has turns left serves the turn. */
  scripts: readonly FakeScript[];
  clock?: Clock;
  /** Multiplies every delay in the scripts. 0 makes tests instant. */
  delayScale?: number;
  /** Asked about every command, as the real ones do. Left out: nothing speaks against any. */
  checkCommand?: CheckCommand;
  isHarmless?: IsHarmless;
  mcpTimeoutMs?: number;
  signInDelayMs?: number;
  signInSucceeds?: boolean;
  /** Treat accounts that never signed in as signed in, for tests that don't care. */
  signedInByDefault?: boolean;
  /** Initial state. Default: `not_applicable` for Claude, `ready` for Codex. */
  sandbox?: SandboxState;
  /** What every account has. Default: `sampleModels` of the provider. */
  models?: readonly ModelInfo[];
  /** False: like a provider that never says how full a conversation is. */
  reportsContext?: boolean;
  log?: Log;
}

export interface FakeToolCall {
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
  result: unknown;
}

/** What a turn was asked and did, for assertions. The MCP token is left out on purpose. */
export interface FakeTurn {
  request: Omit<TurnRequest, 'mcp' | 'signal' | 'onOpen'>;
  script: string | null;
  calls: FakeToolCall[];
  /** What it was told while it worked, and has read. */
  told: string[];
  done: DoneEvent | null;
}

export interface FakeProvider extends ProviderAdapter {
  readonly turns: readonly FakeTurn[];
  setQuota(accountId: Id, windows: QuotaWindow[]): void;
  /** Null signs the account out. Two accounts with one label look like the same login. */
  setIdentity(accountId: Id, identity: Identity | null): void;
  /** Null: the account can't be asked, so `listModels` throws. */
  setModels(accountId: Id, models: readonly ModelInfo[] | null): void;
}

const LOGIN_FILE = 'fake-login.json';
const COST_PER_TURN_USD = 0.01;
/** What a real agent reads before its first word: the rules and tools of its program. */
const BASE_TOKENS = 12_000;
/** A tool call with what it gives back. */
const CALL_TOKENS = { in: 900, out: 80 };
const tokensOf = (chars: number): number => Math.ceil(chars / 4);
const CONTEXT_WINDOW: Record<ProviderId, number> = { claude: 200_000, codex: 258_400 };
/** Kept free to sum up a full conversation. */
const COMPACT_BUFFER = 33_000;
/** What `BASE_TOKENS` is made of. */
const BASE_PARTS: readonly ContextPart[] = [
  { id: 'system_prompt', kind: 'used', name: 'System prompt', size: 2900 },
  { id: 'system_tools', kind: 'used', name: 'System tools', size: 6100 },
  {
    id: 'mcp_tools', kind: 'used', name: 'MCP tools', size: 2600, itemCount: 4,
    items: [{ name: 'orc: create_task', size: 1100 }, { name: 'orc: update_task', size: 800 }, { name: 'orc: get_board', size: 400 }, { name: 'orc: save_note', size: 300 }],
  },
  { id: 'mcp_instructions', kind: 'used', name: 'MCP server instructions', size: 400 },
];
/** As Claude Code reports it. Codex names only the total. */
const partsOf = (size: number, window: number): ContextPart[] => [
  ...BASE_PARTS,
  { id: 'messages', kind: 'used', name: 'Messages', size: size - BASE_TOKENS },
  { id: 'autocompact_buffer', kind: 'buffer', name: 'Autocompact buffer', size: COMPACT_BUFFER },
  { id: 'free_space', kind: 'free', name: 'Free space', size: Math.max(0, window - COMPACT_BUFFER - size) },
  {
    id: 'system_tools_deferred', kind: 'deferred', name: 'System tools (deferred)', size: 3400, itemCount: 2,
    items: [{ name: 'WebSearch', size: 1900 }, { name: 'NotebookEdit', size: 1500 }],
  },
];
const HOUR_MS = 3_600_000;
const ALIVE_EVERY_MS = 1000;

interface Turn {
  request: TurnRequest;
  approve: Approve;
  record: FakeTurn;
  signal: AbortSignal;
  /** Aborted when the turn ends, so nobody keeps waiting for an approval. */
  approvals: AbortController;
  saved: Map<string, unknown>;
  memory: Map<string, unknown>;
  mcp: McpSession | null;
  blocks: number;
  calls: number;
  lastText: string;
  /** Of everything it has said. */
  chars: number;
  todo: TodoStep[] | null;
  script: FakeScript | null;
  /** Told and not read yet. */
  waiting: { text: string; became(passed: Passed): void }[];
  end: DoneEvent | null;
  isOver: boolean;
}

const roleByTools = (offered: readonly string[]): AgentRole | null =>
  offered.includes('create_task') ? 'lead'
  : offered.includes('submit_result') ? 'worker'
  : offered.includes('give_verdict') ? 'reviewer'
  : offered.includes('get_board') ? 'adviser'
  : offered.includes('save_note') ? 'direct'
  : null;

const errorDone = (kind: Extract<DoneEvent, { outcome: 'error' }>['kind'], text: string): DoneEvent => ({
  type: 'done',
  outcome: 'error',
  kind,
  text,
});

/** A turn that ends early on purpose, with the `done` it wants. */
class TurnFailure extends Error {
  readonly done: DoneEvent;
  constructor(done: DoneEvent) {
    super(done.text);
    this.done = done;
  }
}

const matchesText = (pattern: string | RegExp | undefined, text: string): boolean =>
  pattern === undefined || (typeof pattern === 'string' ? text.includes(pattern) : text.search(pattern) >= 0);

const matchesRequest = (match: FakeMatch, request: TurnRequest): boolean =>
  (match.provider === undefined || match.provider === request.account.provider) &&
  (match.accountId === undefined || match.accountId === request.account.id) &&
  (match.access === undefined || match.access === request.access) &&
  (match.resume === undefined || match.resume === (request.resumeRef !== undefined)) &&
  (match.model === undefined || matchesText(match.model, request.model ?? '')) &&
  matchesText(match.prompt, request.prompt) &&
  matchesText(match.instructions, request.instructions);

export const createFakeProvider = (options: FakeProviderOptions): FakeProvider => {
  const {
    provider,
    scripts,
    checkCommand = () => null,
    isHarmless = () => false,
    clock = Date.now,
    delayScale = 1,
    mcpTimeoutMs = 30_000,
    signInDelayMs = 1000,
    signInSucceeds = true,
    signedInByDefault = false,
    models = sampleModels[provider],
    reportsContext = true,
    log = () => {},
  } = options;

  const turns: FakeTurn[] = [];
  const used = new Map<FakeScript, number>();
  const costs = new Map<string, number>();
  /** How many tokens each conversation has grown to. */
  const contexts = new Map<string, number>();
  const memories = new Map<string, Map<string, unknown>>();
  const quota = new Map<Id, Map<string, QuotaWindow>>();
  const modelLists = new Map<Id, readonly ModelInfo[] | null>();
  /** Null: it doesn't say. */
  const listOf = (accountId: Id): readonly ModelInfo[] | null => {
    const list = modelLists.get(accountId);
    return list === undefined ? models : list;
  };
  const sandboxes = new Map<Id, SandboxState>();
  const running = new Set<{ accountId: Id; stop: AbortController }>();
  const signIns = new Set<{ accountId: Id; cancel(): void }>();

  const sandboxOf = (accountId: Id): SandboxState =>
    sandboxes.get(accountId) ?? options.sandbox ?? (provider === 'codex' ? 'ready' : 'not_applicable');
  const checkOf = (accountId: Id): SandboxCheck => {
    const state = sandboxOf(accountId);
    return { state, note: state === 'needs_setup' ? 'The simulated sandbox is not set up yet.' : null };
  };

  // Sign-in is kept in the account folder, like a real login, so it survives a restart.
  const readLogin = async (account: ProviderAccount): Promise<Identity | null | undefined> => {
    try {
      return JSON.parse(await readFile(join(account.homeDir, LOGIN_FILE), 'utf8')) as Identity | null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const writeLogin = async (homeDir: string, identity: Identity | null): Promise<void> => {
    await mkdir(homeDir, { recursive: true });
    await writeFile(join(homeDir, LOGIN_FILE), JSON.stringify(identity));
  };
  const identityFor = (account: ProviderAccount): Identity => ({
    label: account.auth === 'api_key' ? `API key (${account.id})` : `demo-${account.id}@example.com`,
    plan: account.auth === 'api_key' ? null : 'Demo',
    expiresAt: null,
  });
  /** Set by tests through `setIdentity`; wins over the account folder. */
  const identities = new Map<Id, Identity | null>();
  /** Undefined: this account never signed in or out. */
  const loginOf = async (account: ProviderAccount): Promise<Identity | null | undefined> =>
    identities.has(account.id) ? identities.get(account.id) : readLogin(account);

  const quotaOf = (accountId: Id): Map<string, QuotaWindow> => {
    let windows = quota.get(accountId);
    if (!windows) {
      const now = clock();
      windows = new Map(
        [
          { label: '5h', minutes: 300, usedPct: 12, resetsAt: now + 4 * HOUR_MS, model: null },
          { label: 'weekly', minutes: 10_080, usedPct: 7, resetsAt: now + 120 * HOUR_MS, model: null },
        ].map(w => [w.label, w]),
      );
      quota.set(accountId, windows);
    }
    return windows;
  };

  const wait = (ms: number, signal: AbortSignal): Promise<void> => sleep(ms * delayScale, signal);

  const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((done, fail) => {
      if (signal.aborted) return fail(signal.reason);
      const onAbort = () => {
        clearTimeout(timer);
        fail(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        done();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });

  const untilAbort = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
    new Promise((done, fail) => {
      const onAbort = () => fail(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      promise.then(done, fail).finally(() => signal.removeEventListener('abort', onAbort));
    });

  const fill = (turn: Turn, text: string): string =>
    text.replace(/\{\{([\w.]+)\}\}/g, (whole, path: string) => {
      const [head = '', ...rest] = path.split('.');
      const { request } = turn;
      const builtIn: Record<string, string> = {
        cwdName: basename(request.cwd),
        turnId: request.turnId,
        accountId: request.account.id,
        provider,
        model: request.model ?? 'default',
      };
      let value: unknown = turn.saved.has(head) ? turn.saved.get(head) : builtIn[head];
      for (const key of rest) value = (value as Record<string, unknown> | null | undefined)?.[key];
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new TurnFailure(errorDone('other', `The fake script has an unknown placeholder ${whole}`));
      }
      return String(value);
    });

  const fillAll = (turn: Turn, value: unknown): unknown => {
    if (typeof value === 'string') return fill(turn, value);
    if (Array.isArray(value)) return value.map(item => fillAll(turn, item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillAll(turn, item)]));
    }
    return value;
  };

  /**
   * Made up, but in proportion: every tool call is one more request, and each request reads the whole
   * conversation again, from the cache. Undefined for a turn that failed before the agent did anything.
   */
  const usageOf = ({ request, calls, blocks, chars }: Turn, ref: string, outcome: DoneEvent['outcome']): TokenUse | undefined => {
    if (calls + blocks === 0 && outcome !== 'ok') return undefined;
    const before = contexts.get(ref) ?? 0;
    const start = before === 0 ? BASE_TOKENS + tokensOf(request.instructions.length) : 0;
    const fresh = start + tokensOf(request.prompt.length) + calls * CALL_TOKENS.in;
    const outputTokens = Math.max(1, tokensOf(chars) + calls * CALL_TOKENS.out);
    contexts.set(ref, before + fresh + outputTokens);
    const cachedTokens = before * (calls + 1) + fresh * calls;
    // One names what it writes to the cache and the other doesn't, so that the page is seen with both.
    return provider === 'claude'
      ? { inputTokens: 4 * (calls + 1), cachedTokens, cacheWriteTokens: fresh, outputTokens }
      : { inputTokens: fresh, cachedTokens, cacheWriteTokens: 0, outputTokens };
  };

  /** Grows with each call, as with the real ones, and is less than what the end says. */
  const todoLine = ({ calls, chars, request }: Turn, steps: TodoStep[]): AgentEvent => {
    const fresh = tokensOf(request.prompt.length) + calls * CALL_TOKENS.in;
    return { type: 'todo', steps, usage: { inputTokens: fresh, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: Math.max(1, tokensOf(chars) + calls * CALL_TOKENS.out) } };
  };

  const connect = async (turn: Turn): Promise<McpSession> => {
    if (!turn.request.mcp) throw new TurnFailure(errorDone('other', 'This turn has no tools'));
    try {
      turn.mcp ??= await openMcp(turn.request.mcp, turn.signal, mcpTimeoutMs);
      return turn.mcp;
    } catch (error) {
      turn.signal.throwIfAborted();
      // The cause can quote request headers, so it is not passed on.
      log('warn', 'Fake agent could not reach the MCP server', { name: (error as Error).name });
      throw new TurnFailure(errorDone('process', 'Could not connect to the MCP server'));
    }
  };

  const toolLine = (turn: Turn, name: string, summary: string) => {
    const callId = `${turn.request.turnId}-${++turn.calls}`;
    return {
      start: { type: 'tool', callId, name, summary, phase: 'start' } satisfies AgentEvent,
      end: (ok: boolean) => ({ type: 'tool', callId, name, summary, phase: 'end', ok }) satisfies AgentEvent,
    };
  };

  /** Where a script means inside the working folder. Null when it points out of it. */
  const inCwd = (cwd: string, path: string): string | null => {
    const target = resolve(cwd, path);
    const inside = relative(cwd, target);
    return inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? null : target;
  };

  const readInCwd = async (cwd: string, path: string): Promise<string | null> => {
    const target = inCwd(cwd, path);
    return target === null ? null : readFile(target, 'utf8').catch(() => null);
  };

  const contextOf = ({ record, saved, memory }: Turn): FakeContext => ({
    request: record.request,
    saved,
    memory,
    readFile: path => readInCwd(record.request.cwd, path),
  });

  const toCheck = ({ cwd: root, account: { homeDir }, isDirect = false }: FakeTurn['request'], { command, cwd, shell = 'bash' }: Extract<TurnApprovalDetail, { kind: 'command' }>): CommandToCheck => ({
    shell, command, cwd, root, accountDir: homeDir, tempDir: join(homeDir, 'temp'), isDirect,
  });

  /** `literal`: the texts are final and may contain anything, also what looks like a placeholder. */
  async function* runStep(turn: Turn, step: FakeStep, literal: boolean): AsyncGenerator<AgentEvent> {
    const { request, signal } = turn;
    const written = (text: string) => (literal ? text : fill(turn, text));
    switch (step.type) {
      case 'text': {
        const text = written(step.text);
        const block = `b${++turn.blocks}`;
        const size = Math.max(1, step.chunkSize ?? 16);
        for (let at = 0; at < text.length; at += size) {
          if (step.chunkDelayMs) await wait(step.chunkDelayMs, signal);
          turn.chars += Math.min(size, text.length - at);
          yield { type: 'text_delta', block, text: text.slice(at, at + size) };
        }
        turn.lastText = text;
        yield { type: 'text', block, text };
        return;
      }
      case 'delay':
        await wait(step.ms, signal);
        return;
      case 'activity':
        yield { type: 'activity', activity: step.activity };
        return;
      case 'think':
        for (let left = step.ms * delayScale; ; left -= ALIVE_EVERY_MS) {
          yield { type: 'alive' };
          await sleep(Math.max(0, Math.min(left, ALIVE_EVERY_MS)), signal);
          if (left <= ALIVE_EVERY_MS) return;
        }
      case 'next':
        yield* runSteps(turn, await step.steps(contextOf(turn)), true);
        return;
      case 'tool': {
        const line = toolLine(turn, step.name, step.summary);
        yield line.start;
        const prints = step.prints ?? [];
        for (const printed of prints) {
          // Codex says it while the command runs, Claude Code only at its end.
          if (provider === 'codex') yield { type: 'output', callId: line.start.callId, text: `${printed}\n` };
          if (step.ms) await wait(step.ms / prints.length, signal);
        }
        if (step.ms && prints.length === 0) await wait(step.ms, signal);
        yield { ...line.end(step.ok ?? true), ...(prints.length > 0 && { output: prints.join('\n') }), ...(step.picture && { picture: step.picture }), ...(step.skills && { skills: step.skills }) };
        if (turn.todo) yield todoLine(turn, turn.todo);
        return;
      }
      case 'todo':
        if (!request.hasTodo) return;
        turn.todo = step.steps;
        yield todoLine(turn, step.steps);
        return;
      case 'mcp': {
        const input = literal ? step.input : (fillAll(turn, step.input) as Record<string, unknown>);
        const session = await connect(turn);
        const line = toolLine(turn, `mcp__${MCP_SERVER_NAME}__${step.tool}`, '');
        yield line.start;
        let result;
        try {
          result = await session.call(step.tool, input);
        } catch {
          signal.throwIfAborted();
          throw new TurnFailure(errorDone('process', `The MCP call ${step.tool} failed`));
        }
        turn.record.calls.push({ tool: step.tool, input, ok: result.ok, result: result.value });
        if (step.saveAs) turn.saved.set(step.saveAs, result.value);
        yield line.end(result.ok);
        if (!result.ok && step.required) {
          throw new TurnFailure(errorDone('other', `${step.tool} was refused: ${String(result.value)}`));
        }
        return;
      }
      case 'write': {
        const path = written(step.path);
        const content = written(step.content);
        const line = toolLine(turn, (await readInCwd(request.cwd, path)) === null ? 'Write' : 'Edit', path);
        yield line.start;
        if (request.access === 'read') {
          yield line.end(false);
          return;
        }
        const target = inCwd(request.cwd, path);
        if (target === null) {
          throw new TurnFailure(errorDone('other', `The fake script writes outside the working folder: ${path}`));
        }
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
        yield line.end(true);
        return;
      }
      case 'approval': {
        // A script can't know the folder of its turn.
        const detail = step.detail.kind === 'command' && step.detail.shell && step.detail.cwd === null ? { ...step.detail, cwd: request.cwd } : step.detail;
        const danger = detail.kind === 'command' ? checkCommand(toCheck(request, detail)) : null;
        const isFine = detail.kind === 'command' && !danger && isHarmless(toCheck(request, detail));
        const answer =
          // The simulated safety check finds nothing risky, unless the script says so.
          isFine || (!danger && (request.access === 'full' || (request.access === 'write' && request.isAutoReviewed && !step.isRisky)))
            ? 'allow'
            : await untilAbort(
                turn.approve({
                  turnId: request.turnId,
                  title: step.title,
                  detail: danger && detail.kind === 'command' ? { ...detail, danger } : detail,
                  signal: AbortSignal.any([signal, turn.approvals.signal]),
                }),
                signal,
              );
        yield* runSteps(turn, (answer === 'allow' ? step.allowed : step.denied) ?? [], literal);
        return;
      }
      case 'quota': {
        const windows = step.windows.map(toWindow);
        const known = quotaOf(request.account.id);
        for (const window of windows) known.set(window.label, window);
        yield { type: 'quota', windows };
        return;
      }
      case 'limit':
        turn.end = {
          type: 'done',
          outcome: 'limit',
          resetsAt: step.resetsInMs === null ? null : clock() + step.resetsInMs,
          model: step.model ?? null,
          text: step.text ?? 'The usage limit of this account is reached',
        };
        return;
      case 'overloaded':
        turn.end = {
          ...errorDone('overloaded', step.text ?? 'The provider is overloaded'),
          ...(step.retryAfterMs === undefined ? {} : { retryAfterMs: step.retryAfterMs }),
        } as DoneEvent;
        return;
      case 'error':
        turn.end = errorDone(step.kind ?? 'other', step.text);
        return;
      case 'crash':
        if (step.partialText) yield { type: 'text_delta', block: `b${++turn.blocks}`, text: step.partialText };
        turn.end = errorDone('process', 'The provider program stopped unexpectedly');
        return;
      case 'hang':
        await untilAbort(new Promise<never>(() => {}), signal);
        return;
      case 'done':
        turn.end = { type: 'done', outcome: 'ok', text: written(step.text) };
        return;
    }
  }

  const toWindow = (window: FakeWindow): QuotaWindow => ({
    label: window.label,
    minutes: window.minutes ?? null,
    usedPct: window.usedPct,
    resetsAt: window.resetsInMs == null ? null : clock() + window.resetsInMs,
    model: window.model ?? null,
  });

  async function* runSteps(turn: Turn, steps: readonly FakeStep[], literal = false): AsyncGenerator<AgentEvent> {
    for (const step of steps) {
      if (turn.end) return;
      turn.signal.throwIfAborted();
      yield* runStep(turn, step, literal);
      yield* readTold(turn);
    }
  }

  async function* readTold(turn: Turn): AsyncGenerator<AgentEvent> {
    for (let next = turn.waiting.shift(); next; next = turn.waiting.shift()) {
      const became = turn.script?.passed ?? 'read';
      next.became(became);
      if (became !== 'read') continue;
      turn.record.told.push(next.text);
      yield* runSteps(turn, turn.script?.told?.(next.text) ?? [], true);
    }
  }

  const pickScript = async (turn: Turn): Promise<FakeScript | undefined> => {
    let offered: string[] | undefined;
    for (const script of scripts) {
      const match = script.match ?? {};
      if ((used.get(script) ?? 0) >= (script.times ?? Infinity) || !matchesRequest(match, turn.request)) continue;
      if (match.role) {
        if (!turn.request.mcp) continue;
        offered ??= await (await connect(turn)).tools();
        if (roleByTools(offered) !== match.role) continue;
      }
      used.set(script, (used.get(script) ?? 0) + 1);
      return script;
    }
    return undefined;
  };

  async function* execute(turn: Turn, ref: string): AsyncGenerator<AgentEvent> {
    const { request } = turn;
    yield { type: 'session', ref };
    const used = listOf(request.account.id)?.find(({ id, isDefault }) => (request.model === undefined ? isDefault : id === request.model));
    if (used) yield { type: 'using', model: used.id, modelName: used.name };
    if ((await loginOf(request.account)) === null) {
      turn.end = errorDone('auth', 'This account is signed out');
      return;
    }
    if (request.access === 'write' && sandboxOf(request.account.id) === 'needs_setup') {
      turn.end = errorDone('sandbox', 'The sandbox needs setup before this account can change files');
      return;
    }
    const script = await pickScript(turn);
    if (!script) {
      turn.end = errorDone('other', 'No fake script matches this turn');
      return;
    }
    turn.record.script = script.name;
    turn.script = script;
    request.onOpen?.(({ text }) => new Promise(became => void (turn.isOver ? became('refused') : turn.waiting.push({ text, became }))));
    yield* runSteps(turn, script.steps);
  }

  async function* run(request: TurnRequest, approve: Approve): AsyncGenerator<AgentEvent> {
    const { mcp: _mcp, signal: _signal, onOpen: _onOpen, ...recorded } = request;
    const record: FakeTurn = { request: recorded, script: null, calls: [], told: [], done: null };
    turns.push(record);
    const handle = { accountId: request.account.id, stop: new AbortController() };
    const ref = request.resumeRef ?? `fake-${provider}-${randomUUID()}`;
    const memory = memories.get(ref) ?? new Map<string, unknown>();
    memories.set(ref, memory);
    const turn: Turn = {
      request,
      approve,
      record,
      signal: AbortSignal.any([request.signal, handle.stop.signal]),
      approvals: new AbortController(),
      saved: new Map(),
      memory,
      mcp: null,
      blocks: 0,
      calls: 0,
      lastText: '',
      chars: 0,
      todo: null,
      script: null,
      waiting: [],
      end: null,
      isOver: false,
    };
    running.add(handle);
    let done: DoneEvent;
    try {
      if (!turn.signal.aborted) {
        for await (const event of execute(turn, ref)) {
          // Leaving the loop stops the script before its next side effect.
          if (turn.signal.aborted) break;
          yield event;
          if (turn.signal.aborted) break;
        }
      }
      done = turn.end ?? { type: 'done', outcome: 'ok', text: turn.lastText || 'Done.' };
    } catch (error) {
      done =
        error instanceof TurnFailure
          ? error.done
          : errorDone('process', `The fake agent failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      turn.isOver = true;
      for (const { became } of turn.waiting.splice(0)) became('refused');
      turn.approvals.abort();
      await turn.mcp?.close();
      running.delete(handle);
    }
    if (turn.signal.aborted) done = { type: 'done', outcome: 'interrupted', text: 'Stopped' };
    else if (provider === 'claude') {
      const total = (costs.get(ref) ?? 0) + COST_PER_TURN_USD;
      costs.set(ref, total);
      done = { ...done, sessionCostUsd: total };
    }
    const usage = usageOf(turn, ref, done.outcome);
    if (usage) done = { ...done, usage };
    const size = contexts.get(ref);
    if (usage && size && reportsContext) {
      const window = CONTEXT_WINDOW[provider];
      done = { ...done, context: { used: size, window, ...(provider === 'claude' && { parts: partsOf(size, window), compactAt: window - COMPACT_BUFFER }) } };
    }
    record.done = done;
    yield done;
  }

  const startSignIn = async (account: ProviderAccount, _method: SignInMethod): Promise<SignIn> => {
    let settle: (ok: boolean) => void = () => {};
    const finished = new Promise<boolean>(done => (settle = done));
    let over = false;
    const finish = (ok: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signIns.delete(entry);
      settle(ok);
    };
    const timer = setTimeout(() => {
      if (!signInSucceeds) return finish(false);
      over = true;
      signIns.delete(entry);
      writeLogin(account.homeDir, identityFor(account)).then(
        () => {
          if (identities.get(account.id) === null) identities.delete(account.id);
          settle(true);
        },
        () => settle(false),
      );
    }, signInDelayMs);
    const entry = { accountId: account.id, cancel: () => finish(false) };
    signIns.add(entry);
    return { url: null, finished, cancel: entry.cancel };
  };

  return {
    provider,
    turns,
    startSignIn,
    async signInWithKey(account, apiKey) {
      if (!apiKey.trim()) throw new OrcError('invalid', 'The API key is empty');
      await writeLogin(account.homeDir, identityFor({ ...account, auth: 'api_key' }));
    },
    async signOut(account) {
      identities.delete(account.id);
      await writeLogin(account.homeDir, null);
    },
    async whoAmI(account) {
      const login = await loginOf(account);
      return login === undefined ? (signedInByDefault ? identityFor(account) : null) : login;
    },
    async sandbox(account) {
      return checkOf(account.id);
    },
    async setUpSandbox(account) {
      if (sandboxOf(account.id) === 'needs_setup') sandboxes.set(account.id, 'ready');
      return checkOf(account.id);
    },
    run,
    async readQuota(account) {
      return [...quotaOf(account.id).values()];
    },
    async listModels(account) {
      const list = listOf(account.id);
      if (list === null) throw new OrcError('unavailable', 'The simulated provider did not say which models it has.');
      return list.map(model => ({ ...model }));
    },
    async dispose(accountId) {
      const mine = (entry: { accountId: Id }) => accountId === undefined || entry.accountId === accountId;
      for (const turn of [...running].filter(mine)) turn.stop.abort();
      for (const signIn of [...signIns].filter(mine)) signIn.cancel();
    },
    setQuota(accountId, windows) {
      quota.set(accountId, new Map(windows.map(w => [w.label, w])));
    },
    setIdentity(accountId, identity) {
      identities.set(accountId, identity);
    },
    setModels(accountId, list) {
      modelLists.set(accountId, list);
    },
  };
};

/** For wiring the fake where a real provider would go. */
export const fakeProviderFactory =
  (options: FakeProviderOptions): CreateProvider =>
  deps =>
    createFakeProvider({ log: deps.log, ...options });
