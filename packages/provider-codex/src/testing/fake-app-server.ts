/**
 * Stands in for `codex app-server`. It speaks the same protocol and copies the behaviour that
 * was seen in the real one (0.162.1 and 0.180.0), above all where that is surprising.
 * The text of the prompt decides what a turn does. Everything received goes to `received.jsonl`.
 *
 * Started as: node fake-app-server.ts [--flag ...] app-server | login status
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';

type Json = Record<string, any>;

const args = process.argv.slice(2);
const has = (flag: string) => args.includes(`--${flag}`);
const home = process.env.CODEX_HOME;
if (!home) throw new Error('CODEX_HOME is not set');
const file = (name: string) => join(home, name);
const config = () => (existsSync(file('config.toml')) ? readFileSync(file('config.toml'), 'utf8') : '');
const loginFile = file('fake-login.json');
const login = (): Json | null => (existsSync(loginFile) ? JSON.parse(readFileSync(loginFile, 'utf8')) : null);

if (args.includes('status')) {
  console.log(login() ? 'Logged in' : 'Not logged in');
  process.exit(login() ? 0 : 1);
}
if (has('broken')) {
  console.error('\u001b[31mError loading config.toml: unknown key `modle`\u001b[0m');
  process.exit(1);
}

appendFileSync(file('starts.txt'), `${process.pid}\n`);

const savedThreads = (): string[] => (existsSync(file('threads.json')) ? JSON.parse(readFileSync(file('threads.json'), 'utf8')) : []);
/** The sandbox setting is read when the program starts, as in the real one. */
const readyAtStart = /sandbox\s*=\s*"unelevated"/.test(config());
let account = login();
let initialized = false;
let counter = 0;
let requestId = 0;
const uid = (kind: string) => `${kind}-${process.pid}-${(counter += 1)}`;

interface Thread {
  id: string;
  params: Json;
  sandbox: Json;
  turn: { id: string; interrupt(): void } | null;
}
const loaded = new Map<string, Thread>();
/** What the last turn of a thread that counted was told, by thread. */
const used = new Map<string, Json>();
const waiting = new Map<number, (message: Json) => void>();

const send = (...messages: Json[]) => process.stdout.write(messages.map(message => `${JSON.stringify(message)}\n`).join(''));
/** Goes out together with the next answer, right behind it. */
const behind: Json[] = [];
const notify = (method: string, params: Json) => send({ method, params, emittedAtMs: Date.now() });
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const ask = (method: string, params: Json): Promise<Json> => {
  const id = requestId++;
  return new Promise(resolve => {
    waiting.set(id, resolve);
    send({ id, method, params });
  });
};

const sandboxOf = (mode: string): Json => {
  if (mode === 'danger-full-access') return { type: 'dangerFullAccess' };
  // The silent downgrade: no error and no warning.
  if (mode === 'workspace-write' && /sandbox\s*=\s*"(unelevated|elevated)"/.test(config())) {
    return { type: 'workspaceWrite', writableRoots: [], networkAccess: false };
  }
  return { type: 'readOnly', networkAccess: false };
};

const now = () => Math.floor(Date.now() / 1000);
const limits = (primary: number | null, limitId: string | null = 'codex'): Json => ({
  limitId,
  limitName: null,
  primary: primary === null ? null : { usedPercent: primary, windowDurationMins: 300, resetsAt: now() + 3600 },
  secondary: null,
  individualLimit: null,
});
/** The limit of a single model, next to the one of the plan. */
const sparkLimits = (primary: number): Json => ({ ...limits(primary, 'codex_bengalfox'), limitName: 'GPT-5.3-Codex-Spark', secondary: { usedPercent: primary, windowDurationMins: 10080, resetsAt: now() + 86400 } });

const runTurn = async (thread: Thread, prompt: string) => {
  const threadId = thread.id;
  const turnId = uid('turn');
  let interrupted = false;
  let wake = () => {};
  const stopped = new Promise<void>(resolve => (wake = resolve));
  thread.turn = {
    id: turnId,
    interrupt: () => {
      interrupted = true;
      if (!prompt.includes('deaf')) wake();
    },
  };
  writeFileSync(file('threads.json'), JSON.stringify([...new Set([...savedThreads(), threadId])]));
  const at = { threadId, turnId };
  const start = (item: Json) => notify('item/started', { ...at, item, startedAtMs: Date.now() });
  const complete = (item: Json) => notify('item/completed', { ...at, item, completedAtMs: Date.now() });
  const say = async (words: string, phase: string | null = null) => {
    const id = uid('message');
    start({ type: 'agentMessage', id, text: '', phase });
    for (const delta of words.match(/.{1,6}/gs) ?? []) notify('item/agentMessage/delta', { ...at, itemId: id, delta });
    complete({ type: 'agentMessage', id, text: words, phase });
  };
  const end = (status: string, error: Json | null = null) => {
    thread.turn = null;
    notify('turn/completed', { threadId, turn: { id: turnId, items: [], itemsView: 'notLoaded', status, error, startedAt: now(), completedAt: now(), durationMs: 1 } });
  };
  const fail = (codexErrorInfo: unknown, message: string) => {
    const error = { message, codexErrorInfo, additionalDetails: null };
    notify('error', { ...at, error, willRetry: false });
    end('failed', error);
  };
  const shell = (command: string, status: string, exitCode: number | null = null) => ({
    type: 'commandExecution',
    id: '',
    command: `pwsh -Command '${command}'`,
    commandActions: [{ type: 'unknown', command }],
    cwd: thread.params.cwd,
    status,
    exitCode,
    aggregatedOutput: null,
  });

  return {
    turnId,
    go: async () => {
      notify('turn/started', { threadId, turn: { id: turnId, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null } });
      complete({ type: 'userMessage', id: uid('user'), content: [] });

      if (prompt.includes('usage limit')) {
        if (prompt.includes('one model')) notify('account/rateLimits/updated', { rateLimits: sparkLimits(100) });
        else if (!prompt.includes('no numbers')) notify('account/rateLimits/updated', { rateLimits: limits(100) });
        return fail('usageLimitExceeded', 'You have hit your usage limit.');
      }
      if (prompt.includes('overloaded')) return fail({ responseTooManyFailedAttempts: { httpStatusCode: 429 } }, 'Too many requests');
      if (prompt.includes('expired login')) return fail('unauthorized', 'Your session has expired');
      if (prompt.includes('crash')) process.exit(3);
      if (prompt.includes('garbage')) process.stdout.write('this is not json\n{"method":"item/started","params":{"threadId":"x","item":7}}\n');
      if (prompt.includes('endless line')) return void setInterval(() => process.stdout.write('x'.repeat(1024 * 1024)), 1);
      if (prompt.includes('quota')) {
        notify('account/rateLimits/updated', { rateLimits: limits(42.5) });
        notify('account/rateLimits/updated', { rateLimits: limits(null) });
      }
      if (prompt.includes('count')) {
        const before = used.get(threadId)?.tokenUsage.total;
        const last = { totalTokens: 1020, inputTokens: 1000, cachedInputTokens: 700, cacheWriteInputTokens: 200, outputTokens: 20, reasoningOutputTokens: 5 };
        const total = Object.fromEntries(Object.entries(last).map(([name, count]) => [name, count + (before?.[name] ?? 0)]));
        const params = { ...at, tokenUsage: { total, last, modelContextWindow: 258400 } };
        used.set(threadId, params);
        notify('thread/tokenUsage/updated', params);
        // Again with each reading of the limits, although nothing was added.
        notify('thread/tokenUsage/updated', params);
      }
      if (prompt.includes('token')) await say(thread.params.config.mcp_servers.orc.http_headers.Authorization);
      if (prompt.includes('command')) {
        const id = uid('command');
        start({ ...shell('pnpm test', 'inProgress'), id });
        complete({ ...shell('pnpm test', prompt.includes('failing') ? 'failed' : 'completed', prompt.includes('failing') ? 1 : 0), id });
      }
      if (prompt.includes('chatty build')) {
        const id = uid('command');
        start({ ...shell('pnpm build', 'inProgress'), id });
        for (const delta of ['one\n', 'two\n']) notify('item/commandExecution/outputDelta', { ...at, itemId: id, delta });
        complete({ ...shell('pnpm build', 'completed', 0), aggregatedOutput: 'one\ntwo\n', id });
        notify('error', { ...at, error: { message: 'Busy', codexErrorInfo: 'serverOverloaded', additionalDetails: null }, willRetry: true });
      }
      if (prompt.includes('plan')) {
        // As recorded from Codex 0.162.1, see real.test.ts.
        const plan = (...statuses: string[]) => statuses.map((status, i) => ({ step: `Step ${i + 1}`, status }));
        notify('turn/plan/updated', { ...at, explanation: null, plan: plan('inProgress', 'pending') });
        notify('turn/plan/updated', { ...at, turnId: 'an earlier turn', explanation: null, plan: plan('pending') });
        notify('turn/plan/updated', { ...at, explanation: 'One is done', plan: [...plan('completed', 'inProgress'), { step: 'Odd', status: 'new' }, 7] });
      }
      if (prompt.includes('think')) {
        const item = { type: 'reasoning', id: uid('reasoning'), summary: [], content: [] };
        start(item);
        for (let i = 0; i < 44; i += 1) {
          await sleep(50);
          notify('item/reasoning/summaryTextDelta', { ...at, itemId: item.id, delta: 'hm ', summaryIndex: 0 });
        }
        complete(item);
      }
      if (prompt.includes('connector')) {
        start({ type: 'mcpToolCall', id: uid('mcp'), server: 'codex_apps', tool: 'gmail_send', arguments: {}, status: 'inProgress' });
        await stopped;
        return end('interrupted');
      }
      if (prompt.includes('refused too often')) return end('interrupted');
      if (prompt.includes('picture')) {
        const item = { type: 'imageGeneration', id: uid('image'), status: 'inProgress' };
        start(item);
        // Codex goes on by itself where nobody minds.
        await Promise.race([stopped, sleep(300)]);
        if (interrupted) return end('interrupted');
        complete({ ...item, status: 'completed' });
      }
      if (prompt.includes('mcp tool')) {
        const item = { type: 'mcpToolCall', id: uid('mcp'), server: 'orc', tool: 'get_task', arguments: {}, result: null, error: null };
        start({ ...item, status: 'inProgress' });
        complete({ ...item, status: 'completed' });
      }
      if (prompt.includes('may I run')) {
        const id = uid('command');
        start({ ...shell('git push', 'inProgress'), id });
        const more = prompt.includes('more rights') ? { additionalPermissions: { network: { enabled: true }, fileSystem: null } } : {};
        const params = { kind: 'command', ...at, itemId: id, environmentId: 'local', reason: 'I need the network', command: `pwsh -Command 'git push'`, cwd: thread.params.cwd, ...more };
        const id0 = requestId;
        const asked = ask('item/commandExecution/requestApproval', params);
        if (prompt.includes('withdraw')) {
          await sleep(100);
          notify('serverRequest/resolved', { threadId, requestId: id0 });
          await say('withdrawn');
        } else {
          const reply = await Promise.race([asked, stopped.then(() => null)]);
          if (reply === null) {
            notify('serverRequest/resolved', { threadId, requestId: id0 });
            complete({ ...shell('git push', 'declined'), id });
            return end('interrupted');
          }
          const accepted = reply.result?.decision === 'accept';
          complete({ ...shell('git push', accepted ? 'completed' : 'declined'), id });
          await say(accepted ? 'pushed' : `not pushed: ${JSON.stringify(reply.result)}`);
        }
      }
      if (prompt.includes('type into it')) {
        const { result } = await ask('item/commandExecution/requestApproval', { kind: 'writeStdin', ...at, itemId: uid('command'), command: null });
        await say(JSON.stringify(result));
      }
      if (prompt.includes('may I edit')) {
        const id = uid('patch');
        const changes = [{ path: join(thread.params.cwd, 'src', 'a.ts'), kind: { type: 'add' }, diff: '+hello' }];
        if (!prompt.includes('nameless')) start({ type: 'fileChange', id, changes, status: 'inProgress' });
        const reply = await ask('item/fileChange/requestApproval', { ...at, itemId: id, reason: null, grantRoot: null });
        await say(JSON.stringify(reply.result));
      }
      if (prompt.includes('every request')) {
        const answers: Json = {};
        for (const method of [
          'item/permissions/requestApproval',
          'item/tool/requestUserInput',
          'mcpServer/elicitation/request',
          'item/tool/call',
          'execCommandApproval',
          'account/chatgptAuthTokens/refresh',
          'something/new',
        ]) {
          const { result, error } = await ask(method, at);
          answers[method] = result ?? { error: error?.code };
        }
        await say(JSON.stringify(answers));
      }
      if (prompt.includes('leave a server') || prompt.includes('long command')) {
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
        writeFileSync(file('command.pid'), String(child.pid));
        start({ ...shell('pnpm dev', 'inProgress'), id: uid('command') });
        if (prompt.includes('long command')) {
          await stopped;
          return end('interrupted');
        }
      }
      if (prompt.includes('wait') || prompt.includes('deaf')) {
        notify('item/agentMessage/delta', { ...at, itemId: 'half', delta: 'Half a sen' });
        await Promise.race([stopped, sleep(60_000)]);
        if (interrupted) return end('interrupted');
      }
      await say('Working on it');
      await say('All done', 'final_answer');
      return end('completed');
    },
  };
};

const model = (id: string, more: Json = {}): Json => ({ id, model: id, displayName: id.toUpperCase(), description: `About ${id}.`, hidden: false, isDefault: false, ...more });
const thread = (id: string) => ({ thread: { id, path: null, cwd: '', cliVersion: '0.180.0' } });
class Refusal extends Error {}

/** What a thread runs with, as both answers for one say it. */
const usingOf = ({ model }: Json) => ({ model: model ?? 'gpt-6.1-sol', reasoningEffort: 'medium' });

const handlers: Record<string, (params: Json) => unknown> = {
  initialize: () => {
    initialized = true;
    return { userAgent: 'fake/0.180.0', codexHome: home, platformFamily: has('unix') ? 'unix' : 'windows', platformOs: 'fake' };
  },
  'config/read': () => ({ config: { cli_auth_credentials_store: has('keyring') ? 'keyring' : 'file' } }),
  'config/value/write': ({ value }) => {
    writeFileSync(file('config.toml'), `${config()}\n[windows]\nsandbox = "${value}"\n`);
    return { status: 'ok' };
  },
  'windowsSandbox/readiness': () => ({ status: readyAtStart ? 'ready' : 'notConfigured' }),
  'windowsSandbox/setupStart': ({ mode }) => {
    setTimeout(() => notify('windowsSandbox/setupCompleted', has('no-admin') ? { mode, success: false, error: 'The prompt was declined' } : { mode, success: true, error: null }), 20);
    return { started: true };
  },
  // Like the real one, it lets a command write in the folder the server was started in, whatever `cwd` says.
  'command/exec': ({ command }) => {
    if (has('dead-sandbox')) return { exitCode: 1, stdout: '', stderr: 'CreateProcessAsUserW failed: 5' };
    for (const path of command.slice(-2)) if (has('leaky-sandbox') || path.startsWith(process.cwd() + sep)) writeFileSync(path, 'x');
    return { exitCode: 0, stdout: '', stderr: '' };
  },
  'account/read': async () => {
    if (has('slow')) await sleep(300);
    if (has('strange-account')) return { nothing: true };
    return { account, requiresOpenaiAuth: true };
  },
  'account/logout': () => {
    rmSync(loginFile, { force: true });
    account = null;
    return {};
  },
  'account/login/start': ({ type, apiKey }) => {
    if (type === 'apiKey') {
      if (apiKey.includes('bad')) throw new Refusal(`Invalid key ${apiKey}`);
      account = { type: 'apiKey' };
      writeFileSync(loginFile, JSON.stringify(account));
      return { type };
    }
    const loginId = uid('login');
    const finish = (success: boolean) => {
      if (success) {
        account = { type: 'chatgpt', email: 'someone@example.com', planType: 'plus', workspaceName: null };
        writeFileSync(loginFile, JSON.stringify(account));
      }
      notify('account/login/completed', { loginId, success, error: success ? null : 'refused' });
    };
    if (has('fast-login')) finish(true);
    else if (!has('no-login')) setTimeout(() => finish(!has('failed-login')), 50);
    return { type, loginId, authUrl: has('odd-url') ? 'https://auth.openai.com.example.net/x' : 'https://auth.openai.com/oauth/authorize?state=1' };
  },
  'account/login/cancel': () => ({ status: 'canceled' }),
  'account/rateLimits/read': () => {
    if (!account) throw new Refusal('codex account authentication required to read rate limits');
    return {
      rateLimits: limits(12),
      rateLimitsByLimitId: { codex: { ...limits(12), secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: now() + 86400 } } },
    };
  },
  // One per page, so that a caller has to ask again. The real one sends hidden ones only when asked to.
  'model/list': ({ cursor }) => {
    const at = Number(cursor ?? 0);
    if (has('strange-models')) return { models: [] };
    if (has('endless-models')) return { data: [model(`gpt-${at}`)], nextCursor: String(at + 1) };
    const all = [model('gpt-6.1-sol', { isDefault: true }), null, model('codex-auto-review', { hidden: true }), model('gpt-6-luna')];
    return { data: [all[at]], nextCursor: at + 1 < all.length ? String(at + 1) : null };
  },
  'thread/start': params => {
    if (has('no-mcp')) throw new Refusal('error creating thread: required MCP servers failed to initialize: orc: no connection');
    const made: Thread = { id: uid('thread'), params, sandbox: sandboxOf(params.sandbox), turn: null };
    loaded.set(made.id, made);
    return { ...thread(made.id), sandbox: made.sandbox, approvalPolicy: has('never-asks') ? 'never' : params.approvalPolicy, ...usingOf(params) };
  },
  'thread/resume': params => {
    const known = loaded.get(params.threadId);
    // Answers for a loaded thread, but with its old settings.
    if (known) return { ...thread(known.id), sandbox: known.sandbox, approvalPolicy: known.params.approvalPolicy, ...usingOf(known.params) };
    if (params.threadId === 'thread-empty') throw new Refusal('failed to read thread: thread-store internal error: failed to read session metadata C:\\x.jsonl: rollout at C:\\x.jsonl is empty');
    if (params.threadId === 'thread-damaged') throw new Refusal('failed to read session metadata C:\\x.jsonl: rollout at C:\\x.jsonl does not start with session metadata');
    if (!savedThreads().includes(params.threadId)) throw new Refusal(`no rollout found for thread id ${params.threadId}`);
    const made: Thread = { id: params.threadId, params, sandbox: sandboxOf(params.sandbox), turn: null };
    loaded.set(made.id, made);
    // Still under the id of the turn before.
    if (used.has(made.id) && !has('silent-count')) behind.push({ method: 'thread/tokenUsage/updated', params: used.get(made.id) });
    return { ...thread(made.id), sandbox: made.sandbox, approvalPolicy: params.approvalPolicy, ...usingOf(params) };
  },
  'thread/unsubscribe': ({ threadId }) => ({ status: loaded.delete(threadId) ? 'unsubscribed' : 'notLoaded' }),
  'turn/start': async ({ threadId, input }) => {
    if (input[0].text.includes('no answer')) return new Promise(() => {});
    const found = loaded.get(threadId);
    if (!found) throw new Refusal(`thread not found: ${threadId}`);
    const { turnId, go } = await runTurn(found, input[0].text);
    setTimeout(() => void go(), 5);
    return { turn: { id: turnId, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null } };
  },
  'turn/steer': ({ threadId, expectedTurnId }) => {
    if (loaded.get(threadId)?.turn?.id !== expectedTurnId) throw new Refusal('no active turn to steer');
    return { turnId: expectedTurnId };
  },
  'turn/interrupt': ({ threadId, turnId }) => {
    const turn = loaded.get(threadId)?.turn;
    if (!turn || turn.id !== turnId) throw new Refusal('no active turn to interrupt');
    turn.interrupt();
    return {};
  },
};

createInterface({ input: process.stdin })
  .on('line', async line => {
    const message: Json = JSON.parse(line);
    appendFileSync(file('received.jsonl'), `${line}\n`);
    const { id, method, params = {} } = message;
    if (method === undefined) {
      waiting.get(id)?.(message);
      waiting.delete(id);
      return;
    }
    if (id === undefined) return;
    if (has('silent') && method !== 'initialize') return;
    if (!initialized && method !== 'initialize') return send({ id, error: { code: -32600, message: 'Not initialized' } });
    const handler = handlers[method];
    if (!handler) return send({ id, error: { code: -32600, message: `unknown method ${method}` } });
    try {
      const result = await handler(params);
      send({ id, result }, ...behind.splice(0));
    } catch (error) {
      send({ id, error: { code: -32600, message: error instanceof Error ? error.message : String(error) } });
    }
  })
  .on('close', () => process.exit(0));
