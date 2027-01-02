import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { agentTempName, DANGER_REASONS, effortSchema, MCP_SERVER_NAME, type AgentEvent, type Approve, type Danger, type DoneEvent, type Log, type PassOn, type ProviderDeps, type QuotaWindow, type ReportedSetup, type TodoStep, type TurnActivity, type TurnAccess, type TurnRequest } from '@orc/contracts';
import type { CodexAccount } from './account.ts';
import { commandEnv } from './environment.ts';
import { callFailure, retryReason, turnFailure, type Failure } from './failure.ts';
import { anyTool, commandApproval, fileApproval, foreignTool, toolEvent } from './items.ts';
import { askUsualModel } from './models.ts';
import { readItem, readTurnError, record, text, type Json, type RequestId, type ThreadItem, type ThreadParams, type TurnError, type TurnStartParams } from './protocol.ts';
import { refuse } from './requests.ts';
import { RpcError } from './rpc.ts';
import type { AppServer, ThreadListener } from './server.ts';
import { PLAN_UPDATED, readPlan } from './todo.ts';
import { TOKENS_USED, TurnTokens } from './tokens.ts';
import { NOT_YET, unlessAborted, within } from './wait.ts';

/** Includes connecting to our own MCP server, which Codex tries several times. */
const OPEN_TIMEOUT_MS = 60_000;
/** Codex 0.162.1 can leave an interrupt unanswered. After this its process is ended. */
const INTERRUPT_DEADLINE_MS = 10_000;
const LIMIT_LOOKUP_MS = 10_000;
const ALIVE_EVERY_MS = 1000;

/**
 * With full access nothing of Codex limits a command, so it has to ask about each, and MINION's own check
 * answers. In the other modes Codex only asks for what its sandbox doesn't let through.
 */
const SANDBOX: Record<TurnAccess, { ask: ThreadParams['sandbox']; reported: string; approvals: ThreadParams['approvalPolicy'] }> = {
  read: { ask: 'read-only', reported: 'readOnly', approvals: 'never' },
  write: { ask: 'workspace-write', reported: 'workspaceWrite', approvals: 'on-request' },
  full: { ask: 'danger-full-access', reported: 'dangerFullAccess', approvals: 'untrusted' },
};

const interrupted = (reason: string): DoneEvent => ({ type: 'done', outcome: 'interrupted', text: reason });
const INTERRUPTED = interrupted('The turn was stopped.');

/** Connectors of the owner's ChatGPT login and plugins could do things that no gate would see. */
const FEATURES_OFF = { apps: false, plugins: false, remote_plugin: false, tool_suggest: false };

/**
 * For a turn that only answers. The read-only sandbox alone would still let a command read any file
 * of this computer, and the tool that draws pictures takes the path of one to start from.
 */
const TOOLS_OFF = { shell_tool: false, unified_exec: false, view_image: false, image_generation: false, goals: false };

const threadParams = async (request: TurnRequest, serverEnv: Record<string, string>): Promise<ThreadParams> => {
  const { account, cwd, access, instructions, model, mcp, env } = request;
  const folders = new Set([resolve(cwd), await realpath(cwd)]);
  const ownEnv = commandEnv(env, serverEnv);
  return {
    cwd,
    model: model ?? null,
    sandbox: SANDBOX[access].ask,
    approvalPolicy: SANDBOX[access].approvals,
    approvalsReviewer: access === 'write' && request.isAutoReviewed ? 'auto_review' : 'user',
    developerInstructions: instructions,
    config: {
      mcp_servers: mcp
        ? {
            [MCP_SERVER_NAME]: {
              url: mcp.url,
              http_headers: { Authorization: `Bearer ${mcp.token}` },
              default_tools_approval_mode: 'approve',
              // Otherwise an agent without tools would start and do its work for nothing.
              required: true,
            },
          }
        : {},
      // Codex's own subagents would get round the board, the scheduler and the quota rules.
      agents: { enabled: false },
      // Our instructions have the AGENTS.md of the base branch already. Codex leaves the file out while
      // the folder is untrusted, but a second copy would go along with every request.
      project_doc_max_bytes: 0,
      features: mcp ? FEATURES_OFF : { ...FEATURES_OFF, ...TOOLS_OFF },
      // The tool writes the agent's own list and does nothing else. Codex leaves it out unless asked.
      tools: { update_plan: { enabled: request.hasTodo === true } },
      ...(mcp ? {} : { web_search: 'disabled' }),
      // Without summaries Codex says nothing at all while it thinks, which can take many minutes.
      // OpenAI refuses them to keys of an organization it hasn't verified, so keys go without.
      ...(account.auth === 'subscription' ? { model_reasoning_summary: 'auto' } : {}),
      // Without this, Codex marks the folder as trusted for a write turn, and then starts the MCP
      // servers and hooks that the repository itself defines.
      projects: Object.fromEntries([...folders].map(folder => [folder, { trust_level: 'untrusted' }])),
      ...(Object.keys(ownEnv).length > 0 ? { shell_environment_policy: { set: ownEnv } } : {}),
    },
  };
};

const ENDED_WITH_ANOTHER =
  'This turn ended too when another turn of this account was stopped: only ending Codex itself could stop that one. Nothing is wrong with this one.';

/** What a turn needs of the deps of the whole adapter. */
type TurnDeps = Pick<ProviderDeps, 'checkCommand' | 'scratchDir' | 'log'>;

type End = { status: string; error: TurnError | null } | { closed: string };

class Turn implements ThreadListener {
  readonly #account: CodexAccount;
  readonly #request: TurnRequest;
  readonly #approve: Approve;
  readonly #signal: AbortSignal;
  readonly #emit: (event: AgentEvent) => void;
  readonly #log: Log;
  readonly #deps: TurnDeps;
  readonly #ended = Promise.withResolvers<End>();
  /** The name of a tool that must not be here. */
  readonly #foreign = Promise.withResolvers<{ tool: string }>();
  readonly #items = new Map<string, ThreadItem>();
  /** Started and not completed. */
  readonly #open = new Map<string, ThreadItem>();
  readonly #streamed = new Set<string>();
  readonly #approvals = new Map<RequestId, AbortController>();
  readonly #tokens: TurnTokens;
  /** To tell the agent something while it works. Set once the turn runs. */
  #tell: ((message: string) => void) | null = null;
  #turnId: string | null = null;
  #isOver = false;
  /** As in the adapter of Claude: what was last said, as JSON. */
  #activity = '';
  #events = 0;
  #aliveAt = 0;
  #answer: string | null = null;
  #lastMessage: string | null = null;
  #lastError: TurnError | null = null;
  #using: ReportedSetup | null = null;
  /** What the agent wrote down last in this turn. */
  #todo: TodoStep[] | null = null;

  constructor(options: { account: CodexAccount; request: TurnRequest; approve: Approve; signal: AbortSignal; emit(event: AgentEvent): void; deps: TurnDeps }) {
    this.#account = options.account;
    this.#request = options.request;
    this.#approve = options.approve;
    this.#signal = options.signal;
    this.#emit = event => {
      this.#events += 1;
      if (event.type === 'text_delta' || event.type === 'text' || event.type === 'tool') this.#activity = '';
      options.emit(event);
    };
    this.#deps = options.deps;
    this.#log = options.deps.log;
    this.#tokens = new TurnTokens(options.request.resumeRef === undefined);
  }

  /** Never rejects. */
  async execute(): Promise<DoneEvent> {
    if (this.#signal.aborted) return INTERRUPTED;
    const { ready, end } = this.#account.checks.startTurn();
    try {
      if ((await unlessAborted(ready, this.#signal)) === NOT_YET) return INTERRUPTED;
      const done = await this.#onAccount();
      const usage = this.#tokens.of(this.#turnId);
      const { context } = this.#tokens;
      return { ...done, ...(usage && { usage }), ...(context && { context }) };
    } finally {
      end();
    }
  }

  async #onAccount(): Promise<DoneEvent> {
    const leasing = this.#account.lease();
    try {
      const lease = await unlessAborted(leasing, this.#signal);
      if (lease === NOT_YET) {
        void leasing.then(late => late.release()).catch(() => {});
        return INTERRUPTED;
      }
      try {
        return await this.#onServer(lease.server);
      } catch (error) {
        // After a call without an answer the server is stopped by us, but that is the failure, not a wish to stop.
        const gaveNoAnswer = error instanceof RpcError && error.code === 'timeout';
        if (this.#signal.aborted) return INTERRUPTED;
        const { endedBecause } = lease.server;
        return endedBecause !== null && !gaveNoAnswer ? interrupted(endedBecause) : this.#failed(callFailure(error));
      } finally {
        await lease.release();
      }
    } catch (error) {
      return this.#failed(callFailure(error));
    }
  }

  async #onServer(server: AppServer): Promise<DoneEvent> {
    const { access, prompt, images = [], resumeRef, effort } = this.#request;
    const opening = this.#openThread(server);
    const thread = await unlessAborted(opening, this.#signal);
    if (thread === NOT_YET) {
      // A resumed thread is let go before its next use. Doing it late could hit that next use.
      if (resumeRef === undefined) void opening.then(({ id }) => server.unload(id)).catch(() => {});
      return INTERRUPTED;
    }
    if (thread.sandbox !== SANDBOX[access].reported) {
      await this.#unload(server, thread.id);
      return this.#failed({ outcome: 'error', kind: 'sandbox', text: sandboxProblem(access, thread.sandbox) });
    }

    if (access === 'full' && thread.approvals !== SANDBOX.full.approvals) {
      await this.#unload(server, thread.id);
      return this.#failed({ outcome: 'error', kind: 'other', text: 'Codex would not let MINION check its commands before they run, so the turn was not started.' });
    }

    const detach = server.attach(thread.id, this);
    const inputOf = (words: string, pictures: TurnRequest['images'] = []): TurnStartParams['input'] => [{ type: 'text', text: words, text_elements: [] }, ...pictures.map(({ type, data }) => ({ type: 'image' as const, url: `data:${type};base64,${data}` }))];
    const steer = (words: string, pictures?: TurnRequest['images']) => server.rpc.call('turn/steer', { threadId: thread.id, expectedTurnId: this.#turnId, input: inputOf(words, pictures) });
    this.#tell = message => {
      // Only a help: without it the agent knows no more than that the command was declined.
      steer(message).catch((error: unknown) => this.#log('info', 'Codex did not pass on why a command was stopped', { error: String(error) }));
    };
    const passOn: PassOn = async message => {
      if (this.#isOver || this.#signal.aborted) return 'refused';
      try {
        await steer(message.text, message.images);
        return 'read';
      } catch (error) {
        // A number is an answer of Codex: the turn was over. Without an answer it may have taken the message.
        return error instanceof RpcError && typeof error.code === 'number' ? 'refused' : 'unknown';
      }
    };
    try {
      const params: TurnStartParams = { threadId: thread.id, input: inputOf(prompt, images), ...(effort !== undefined && { effort }) };
      try {
        this.#turnStarted(thread.id, text(record(record(await server.rpc.call('turn/start', params)).turn).id));
      } catch (error) {
        // Without an answer nobody knows whether it runs, and there is no id to stop it by.
        if (error instanceof RpcError && error.code === 'timeout') await this.#account.stop('This turn ended too, because Codex stopped answering and had to be ended.', server);
        throw error;
      }
      this.#report(thread.using);
      this.#request.onOpen?.(passOn);

      const end = await unlessAborted(Promise.race([this.#ended.promise, this.#foreign.promise]), this.#signal);
      if (end === NOT_YET) {
        await this.#interrupt(server, thread.id);
        return INTERRUPTED;
      }
      if ('tool' in end) {
        await this.#interrupt(server, thread.id);
        return this.#failed({ outcome: 'error', kind: 'other', text: `Codex used the tool ${end.tool}, which must not be available here, so the turn was ended.` });
      }
      if ('closed' in end) {
        if (server.endedBecause !== null) return interrupted(server.endedBecause);
        // A crash takes only Codex itself down. The commands it had started go on without it.
        await this.#account.stop(end.closed, server);
        return this.#failed({ outcome: 'error', kind: 'process', text: end.closed });
      }

      if (this.#hasOpenCommand()) server.hasLeftovers = true;
      else await this.#unload(server, thread.id);
      return await this.#result(server, end);
    } finally {
      this.#isOver = true;
      detach();
      for (const approval of this.#approvals.values()) approval.abort();
      for (const item of this.#open.values()) this.#emitTool(item, 'end', false);
    }
  }

  async #openThread(server: AppServer): Promise<{ id: string; sandbox: string | null; approvals: string | null; using: ReportedSetup | null }> {
    const { resumeRef } = this.#request;
    const params = await threadParams(this.#request, server.env);
    if (resumeRef !== undefined) {
      await server.unload(resumeRef);
      params.model ??= await this.#usualModel(server);
    }
    // What the thread has used so far comes right behind the answer, which can be before this turn is attached.
    const detach = server.on(TOKENS_USED, used => text(used.threadId) === resumeRef && this.#tokens.read(used));
    const response = record(
      await (resumeRef === undefined
        ? server.rpc.call('thread/start', params, OPEN_TIMEOUT_MS)
        : server.rpc.call('thread/resume', { threadId: resumeRef, excludeTurns: true, ...params }, OPEN_TIMEOUT_MS)
      ).finally(detach),
    );
    const id = text(record(response.thread).id);
    if (id === null) throw new Error('Codex did not say which thread it opened');
    const model = text(response.model);
    // The effort of the thread. One that this turn asks for comes after it, and Codex doesn't confirm that.
    const effort = this.#request.effort === undefined ? effortSchema.safeParse(response.reasoningEffort).data : undefined;
    const using = model ? { model, ...(effort !== undefined && { effort }) } : null;
    return { id, sandbox: text(record(response.sandbox).type), approvals: text(response.approvalPolicy), using };
  }

  /** For a resumed thread, where no model means the one of its last turn and not the usual one. */
  async #usualModel(server: AppServer): Promise<string | null> {
    try {
      return await askUsualModel(server);
    } catch (error) {
      this.#log('warn', 'Codex did not say which model is the usual one, so this thread keeps its last one', { error: String(error) });
      return null;
    }
  }

  async #unload(server: AppServer, threadId: string): Promise<void> {
    try {
      await server.unload(threadId);
    } catch (error) {
      if (!server.rpc.isClosed) this.#log('warn', 'Codex did not let go of a finished thread', { error: String(error) });
    }
  }

  async #interrupt(server: AppServer, threadId: string): Promise<void> {
    server.rpc.call('turn/interrupt', { threadId, turnId: this.#turnId }, INTERRUPT_DEADLINE_MS).catch((error: unknown) => {
      this.#log('warn', 'Codex did not accept an interrupt', { error: String(error) });
    });
    const end = await within(this.#ended.promise, INTERRUPT_DEADLINE_MS);
    // An interrupted Codex turn keeps its running command alive as a background terminal, and
    // the request to clean those up ends only the shell on Windows, not what runs in it. Ending
    // the process is the only sure way, although it also interrupts the account's other turns.
    if (end === NOT_YET || this.#hasOpenCommand()) await this.#account.stop(ENDED_WITH_ANOTHER, server);
    else await this.#unload(server, threadId);
  }

  #hasOpenCommand(): boolean {
    return [...this.#open.values()].some(({ type }) => type === 'commandExecution');
  }

  #turnStarted(threadId: string, turnId: string | null): void {
    if (turnId === null) throw new Error('Codex did not say which turn it started');
    this.#turnId = turnId;
    // Before its first turn a thread can't be resumed.
    this.#emit({ type: 'session', ref: threadId });
  }

  #report(using: ReportedSetup | null): void {
    // Outside text. A name that long is none.
    if (using === null || using.model === '' || using.model.length > 100 || using.model === this.#using?.model) return;
    this.#using = using;
    this.#emit({ type: 'using', ...using });
  }

  #todos(): void {
    const usage = this.#tokens.of(this.#turnId);
    if (this.#todo) this.#emit({ type: 'todo', steps: this.#todo, ...(usage && { usage }) });
  }

  async #result(server: AppServer, { status, error }: Extract<End, { status: string }>): Promise<DoneEvent> {
    if (status === 'completed') {
      return { type: 'done', outcome: 'ok', text: this.#answer ?? this.#lastMessage ?? 'Codex finished without a final message.' };
    }
    if (status === 'interrupted') {
      // Its safety check does that after several refusals, and Codex doesn't say so here. An error, because
      // an interruption that nobody asked for is tried again without counting, and would be refused again.
      if (this.#request.isAutoReviewed) return this.#failed({ outcome: 'error', kind: 'other', text: 'Codex ended the turn early. Its safety check may have refused too many actions.' });
      return { type: 'done', outcome: 'interrupted', text: 'Codex ended the turn early.' };
    }
    const failure = turnFailure(error ?? this.#lastError);
    if (failure.outcome === 'error') return this.#failed(failure);

    const { limits } = this.#account;
    const model = this.#request.model ?? null;
    let reached = limits.limitReached(model, Date.now());
    if (reached === null && this.#request.account.auth === 'subscription') {
      try {
        this.quota(await this.#account.readLimits(server, LIMIT_LOOKUP_MS));
        reached = limits.limitReached(model, Date.now());
      } catch (lookupError) {
        this.#log('warn', 'Could not read when the Codex limit resets', { error: String(lookupError) });
      }
    }
    return { type: 'done', outcome: 'limit', resetsAt: reached?.resetsAt ?? null, model: reached?.model ?? null, text: failure.text };
  }

  #failed(failure: Failure): DoneEvent {
    const { mcp } = this.#request;
    const reason = mcp ? failure.text.replaceAll(mcp.token, '[hidden]') : failure.text;
    return failure.outcome === 'limit'
      ? { type: 'done', outcome: 'limit', resetsAt: null, model: null, text: reason }
      : { type: 'done', outcome: 'error', kind: failure.kind, text: reason };
  }

  // What the server reports -------------------------------------------------

  closed(reason: string): void {
    this.#ended.resolve({ closed: reason });
  }

  quota(windows: QuotaWindow[]): void {
    if (windows.length > 0) this.#emit({ type: 'quota', windows });
  }

  notify(method: string, params: Json): void {
    // Also that of the turn before, where this one starts to count.
    if (method === TOKENS_USED) this.#tokens.read(params);
    // The rest of an earlier turn in the same thread.
    const turnId = text(params.turnId) ?? text(record(params.turn).id);
    if (this.#turnId !== null && turnId !== null && turnId !== this.#turnId) return;
    const before = this.#events;
    this.#read(method, params);
    if (this.#events === before) this.#alive();
  }

  /** Something arrived that says nothing to the owner, such as thinking. */
  #alive(): void {
    const now = performance.now();
    if (this.#aliveAt !== 0 && now - this.#aliveAt < ALIVE_EVERY_MS) return;
    this.#aliveAt = now;
    this.#emit({ type: 'alive' });
  }

  #does(activity: TurnActivity): void {
    const said = JSON.stringify(activity);
    if (said === this.#activity) return;
    this.#activity = said;
    this.#emit({ type: 'activity', activity });
  }

  #read(method: string, params: Json): void {
    switch (method) {
      case 'item/started': {
        const item = readItem(params.item);
        if (item) this.#start(item);
        if (item?.type === 'reasoning') this.#does({ kind: 'thinking' });
        if (item?.type === 'contextCompaction') this.#does({ kind: 'compacting' });
        return;
      }
      case 'item/commandExecution/outputDelta': {
        const [callId, delta] = [text(params.itemId), text(params.delta)];
        if (callId !== null && delta) this.#emit({ type: 'output', callId, text: delta });
        return;
      }
      case 'item/completed': {
        const item = readItem(params.item);
        if (item) this.#complete(item);
        return;
      }
      case 'item/fileChange/patchUpdated': {
        const item = this.#items.get(text(params.itemId) ?? '');
        if (item) item.fields.changes = params.changes;
        return;
      }
      case PLAN_UPDATED:
        this.#todo = readPlan(params) ?? this.#todo;
        this.#todos();
        return;
      case TOKENS_USED:
        this.#todos();
        return;
      case 'item/agentMessage/delta': {
        const [block, delta] = [text(params.itemId), text(params.delta)];
        if (block === null || !delta) return;
        this.#streamed.add(block);
        this.#emit({ type: 'text_delta', block, text: delta });
        return;
      }
      case 'model/rerouted':
        this.#report({ ...this.#using, model: text(params.toModel) ?? '' });
        return;
      case 'serverRequest/resolved': {
        const id = params.requestId;
        if (typeof id === 'string' || typeof id === 'number') this.#approvals.get(id)?.abort();
        return;
      }
      case 'error':
        // Codex tries again by itself, so this isn't how the turn ends.
        if (params.willRetry !== true) this.#lastError = readTurnError(params.error);
        else this.#does({ kind: 'retrying', why: retryReason(readTurnError(params.error)), until: null });
        return;
      case 'turn/completed': {
        const { status, error } = record(params.turn);
        this.#isOver = true;
        this.#ended.resolve({ status: text(status) ?? 'failed', error: readTurnError(error) });
        return;
      }
      case 'thread/closed':
        this.#ended.resolve({ closed: 'Codex closed the conversation while the turn was running' });
        return;
      default:
    }
  }

  async request(id: RequestId, method: string, params: Json): Promise<unknown> {
    const asksForCommand = method === 'item/commandExecution/requestApproval';
    if (!asksForCommand && method !== 'item/fileChange/requestApproval') {
      this.#log('info', 'Refused a Codex request that has no equivalent here', { method });
      return refuse(method);
    }
    const { access, turnId } = this.#request;
    // Reading turns are told never to ask.
    if (access === 'read' || this.#signal.aborted) return refuse(method);
    if (access === 'full' && !asksForCommand) return { decision: 'accept' };

    const question = asksForCommand ? commandApproval(params) : fileApproval(params, this.#items.get(text(params.itemId) ?? ''));
    if (!question) {
      this.#log('warn', 'Refused a Codex file change that did not say what it changes');
      return refuse(method);
    }
    const { detail } = question;
    let danger: Danger | null = null;
    if (detail.kind === 'command') {
      try {
        danger = this.#check(detail.command, detail.cwd);
      } catch (error) {
        this.#log('error', 'A command could not be checked, so it was refused', { error: error instanceof Error ? error.name : 'unknown' });
        return refuse(method);
      }
      if (danger) detail.danger = danger;
      // Whatever isn't plainly a command goes to the owner.
      else if (access === 'full') return { decision: 'accept' };
    }
    const waiting = new AbortController();
    this.#approvals.set(id, waiting);
    try {
      const answer = await this.#approve({ turnId, ...question, signal: AbortSignal.any([waiting.signal, this.#signal]) });
      if (answer === 'allow') return { decision: 'accept' };
      if (typeof answer === 'object') this.#tell?.(`MINION stopped your last command. ${answer.refused}`);
      else if (danger && !this.#signal.aborted) this.#tell?.(`MINION stopped your last command: ${DANGER_REASONS[danger.why]}, and the owner did not allow it. Do not try the same in another way. Go on without it, and say so in your result if something is left open.`);
      return refuse(method);
    } finally {
      this.#approvals.delete(id);
    }
  }

  #check(command: string, cwd: string | null): Danger | null {
    const { cwd: root, account, isDirect = false } = this.#request;
    const tempDir = join(this.#deps.scratchDir, agentTempName(account));
    return this.#deps.checkCommand({ shell: 'codex', command, cwd, root, tempDir, accountDir: account.homeDir, isDirect });
  }

  #start(item: ThreadItem): void {
    const foreign = this.#request.mcp ? foreignTool(item) : anyTool(item, this.#request.cwd);
    if (foreign !== null) this.#foreign.resolve({ tool: foreign });
    this.#items.set(item.id, item);
    this.#open.set(item.id, item);
    this.#emitTool(item, 'start');
  }

  #complete(item: ThreadItem): void {
    if (item.type === 'agentMessage') {
      this.#open.delete(item.id);
      const message = text(item.fields.text) ?? '';
      if (message === '' && !this.#streamed.has(item.id)) return;
      this.#emit({ type: 'text', block: item.id, text: message });
      this.#lastMessage = message;
      if (item.fields.phase === 'final_answer') this.#answer = message;
      return;
    }
    if (!this.#open.has(item.id)) this.#start(item);
    this.#open.delete(item.id);
    this.#emitTool(item, 'end');
  }

  #emitTool(item: ThreadItem, phase: 'start' | 'end', ok?: boolean): void {
    const event = toolEvent(item, this.#request.cwd, phase, ok, this.#request.mcp === null);
    if (event) this.#emit(event);
  }
}

const sandboxProblem = (access: TurnAccess, reported: string | null): string =>
  access === 'write' && reported === 'readOnly'
    ? 'Codex would run this turn without being able to change files. Set up the sandbox of this account first.'
    : `Codex reported another sandbox (${reported ?? 'none'}) than this turn needs, so it was not started.`;

/** Hands events from callbacks to a consumer that reads at its own speed. */
class Queue {
  readonly #events: AgentEvent[] = [];
  #isClosed = false;
  #wake: () => void = () => {};

  push(event: AgentEvent): void {
    if (this.#isClosed) return;
    this.#events.push(event);
    if (event.type === 'done') this.#isClosed = true;
    this.#wake();
  }

  async *read(): AsyncGenerator<AgentEvent> {
    for (;;) {
      const event = this.#events.shift();
      if (event) {
        yield event;
        if (event.type === 'done') return;
      } else await new Promise<void>(wake => (this.#wake = wake));
    }
  }
}

export async function* runTurn(account: CodexAccount, request: TurnRequest, approve: Approve, deps: TurnDeps): AsyncGenerator<AgentEvent> {
  const queue = new Queue();
  const abandoned = new AbortController();
  const signal = AbortSignal.any([request.signal, abandoned.signal]);
  const turn = new Turn({ account, request, approve, signal, emit: event => queue.push(event), deps });
  const finished = turn.execute().then(done => queue.push(done));
  try {
    yield* queue.read();
  } finally {
    // A consumer that stops reading early has no other way to stop the turn.
    abandoned.abort();
    await finished;
  }
}
