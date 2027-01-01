import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  modelInfoSchema,
  quotaWindowSchema,
  tokenUseSchema,
  type AgentEvent,
  type AgentRole,
  type ApprovalRequest,
  type DoneEvent,
  type ProviderAccount,
  type TurnRequest,
} from '@orc/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chattyDemo, createFakeProvider, sampleModels, type FakeProviderOptions, type FakeScript, type FakeStep } from './index.ts';
import { startToolServer } from './testing/tool-server.ts';

const TOKEN = 'secret-token-123';

interface Received {
  role: AgentRole;
  name: string;
  input: unknown;
}

let server: Awaited<ReturnType<typeof startToolServer>>;
let url: string;
let received: Received[] = [];
let failTool: string | null = null;
let slowTool: string | null = null;

beforeAll(async () => {
  const roleOf = (token: string): AgentRole | null => (token === `${TOKEN}-lead` ? 'lead' : token === `${TOKEN}-worker` ? 'worker' : null);
  server = await startToolServer(roleOf, async ({ role, name, input }) => {
    received.push({ role, name, input });
    if (name === slowTool) await new Promise(resolve => setTimeout(resolve, 3000).unref());
    if (name === failTool) throw new Error('refused');
    return { id: `t${received.length}` };
  });
  url = server.url;
});
afterAll(() => server.close());

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orc-fake-'));
  received = [];
  failTool = null;
  slowTool = null;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const account = (over: Partial<ProviderAccount> = {}): ProviderAccount => ({
  id: 'acc1',
  provider: 'claude',
  auth: 'subscription',
  homeDir: join(dir, 'home'),
  ...over,
});

const request = (over: Partial<TurnRequest> & { role?: AgentRole } = {}): TurnRequest => {
  const { role = 'worker', ...rest } = over;
  return {
    turnId: 'turn1',
    account: account(),
    cwd: dir,
    prompt: 'do it',
    instructions: '',
    access: 'write',
    mcp: { url, token: `${TOKEN}-${role}` },
    env: {},
    signal: new AbortController().signal,
    ...rest,
  };
};

const provider = (scripts: FakeScript[], options: Partial<FakeProviderOptions> = {}) =>
  createFakeProvider({ provider: 'claude', scripts, delayScale: 0, ...options });

const script = (...steps: FakeStep[]): FakeScript[] => [{ name: 's', steps }];

const allow = async () => 'allow' as const;

const collect = async (events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
  const out: AgentEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
};

const doneOf = (events: AgentEvent[]): DoneEvent => {
  const dones = events.filter(e => e.type === 'done');
  expect(dones).toHaveLength(1);
  expect(events.at(-1)).toBe(dones[0]);
  return dones[0] as DoneEvent;
};

describe('turns', () => {
  it('sends a session, deltas that add up to the complete text, and one done', async () => {
    const events = await collect(
      provider(script({ type: 'text', text: 'hello there world', chunkSize: 4 })).run(request(), allow),
    );
    expect(events[0]?.type).toBe('session');
    const deltas = events.flatMap(e => (e.type === 'text_delta' ? [e] : []));
    const full = events.flatMap(e => (e.type === 'text' ? [e] : []));
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.map(d => d.text).join('')).toBe('hello there world');
    expect(full).toEqual([{ type: 'text', block: deltas[0]?.block, text: 'hello there world' }]);
    expect(doneOf(events)).toMatchObject({ outcome: 'ok', text: 'hello there world' });
  });

  it('reports a to-do list only in a turn that has one, and again after each call', async () => {
    const steps = [{ text: 'Read', state: 'doing' as const }];
    const lists = async (hasTodo: boolean) =>
      (await collect(provider(script({ type: 'todo', steps }, { type: 'tool', name: 'Read', summary: 'a' })).run(request({ hasTodo }), allow))).filter(({ type }) => type === 'todo');
    expect(await lists(true)).toEqual([1, 2].map(() => ({ type: 'todo', steps, usage: expect.any(Object) })));
    expect(await lists(false)).toEqual([]);
  });

  it('keeps the ref and a growing cost across resumed turns', async () => {
    const fake = provider(script({ type: 'done', text: 'x' }));
    const first = await collect(fake.run(request(), allow));
    const ref = first[0]?.type === 'session' ? first[0].ref : '';
    const second = await collect(fake.run(request({ turnId: 'turn2', resumeRef: ref }), allow));
    expect(second[0]).toEqual({ type: 'session', ref });
    const cost = (events: AgentEvent[]) => doneOf(events).sessionCostUsd ?? 0;
    expect(cost(second)).toBeGreaterThan(cost(first));
  });

  it('says how full the conversation is, unless it is told to stay quiet about it', async () => {
    const fake = provider(script({ type: 'text', text: 'Fine' }));
    const first = await collect(fake.run(request(), allow));
    const resumeRef = first[0]?.type === 'session' ? first[0].ref : '';
    const second = doneOf(await collect(fake.run(request({ resumeRef }), allow)));
    // The size as it stands: larger, but not by all that both turns have read.
    expect(second.context!.used).toBeGreaterThan(doneOf(first).context!.used);
    expect(second.context!.used).toBeLessThan(second.context!.window!);
    const sum = (kinds: string[]) => second.context!.parts!.reduce((all, { kind, size }) => all + (kinds.includes(kind) ? size : 0), 0);
    expect([sum(['used']), sum(['used', 'buffer', 'free'])]).toEqual([second.context!.used, second.context!.window]);

    // Like the real one, which names only the total.
    const codex = provider(script({ type: 'text', text: 'Fine' }), { provider: 'codex' });
    expect(doneOf(await collect(codex.run(request({ account: account({ provider: 'codex' }) }), allow))).context).not.toHaveProperty('parts');

    const quiet = provider(script({ type: 'text', text: 'Fine' }), { reportsContext: false });
    expect(doneOf(await collect(quiet.run(request(), allow))).context).toBeUndefined();
  });

  it.each(['claude', 'codex'] as const)('says how many tokens a turn of %s used, also when it was stopped', async name => {
    const look: FakeStep = { type: 'tool', name: 'Read', summary: 'a.ts' };
    const fake = provider(
      [{ name: 'stopped', match: { prompt: 'stop' }, steps: [look, { type: 'hang' }] }, { name: 'refused', match: { prompt: 'refuse' }, steps: [{ type: 'overloaded' }] }, ...script(look, { type: 'text', text: 'Fine' })],
      { provider: name },
    );
    const run = async (over: Partial<TurnRequest>) => {
      const events = await collect(fake.run(request({ account: account({ provider: name }), ...over }), allow));
      return { usage: doneOf(events).usage, resumeRef: events[0]?.type === 'session' ? events[0].ref : '' };
    };
    const first = await run({});
    const second = await run({ resumeRef: first.resumeRef });
    const stopped = await run({ prompt: 'stop', signal: AbortSignal.timeout(100) });
    for (const { usage } of [first, second, stopped]) expect(tokenUseSchema.parse(usage)).toEqual(usage);
    // The rules and tools of the program are in the cache by then.
    expect(second.usage!.cachedTokens).toBeGreaterThan(first.usage!.cachedTokens);
    expect((await run({ prompt: 'refuse' })).usage).toBeUndefined();
  });

  it.each([
    [{ type: 'limit', resetsInMs: 60_000 }, { outcome: 'limit', resetsAt: 61_000, model: null }],
    [{ type: 'limit', resetsInMs: 60_000, model: 'opus' }, { outcome: 'limit', resetsAt: 61_000, model: 'opus' }],
    [{ type: 'limit', resetsInMs: null }, { outcome: 'limit', resetsAt: null }],
    [{ type: 'overloaded', retryAfterMs: 5 }, { outcome: 'error', kind: 'overloaded', retryAfterMs: 5 }],
    [{ type: 'error', kind: 'auth', text: 'nope' }, { outcome: 'error', kind: 'auth', text: 'nope' }],
    [{ type: 'crash' }, { outcome: 'error', kind: 'process' }],
  ] satisfies [FakeStep, object][])('ends a %o step as expected', async (step, expected) => {
    const events = await collect(provider(script(step, { type: 'done', text: 'unreached' }), { clock: () => 1000 }).run(request(), allow));
    expect(doneOf(events)).toMatchObject(expected);
  });

  it('leaves the block unfinished on a crash', async () => {
    const events = await collect(provider(script({ type: 'crash', partialText: 'half' })).run(request(), allow));
    expect(events.map(e => e.type)).toEqual(['session', 'using', 'text_delta', 'done']);
  });

  it('serves a script only as often as it says, and matches on account and prompt', async () => {
    const fake = provider([
      { name: 'once', match: { prompt: /do/, accountId: 'acc1' }, times: 1, steps: [{ type: 'done', text: 'first' }] },
      { name: 'other', match: { accountId: 'nobody' }, steps: [{ type: 'done', text: 'wrong' }] },
      { name: 'rest', steps: [{ type: 'done', text: 'later' }] },
    ]);
    expect(doneOf(await collect(fake.run(request(), allow))).text).toBe('first');
    expect(doneOf(await collect(fake.run(request(), allow))).text).toBe('later');
    expect(fake.turns.map(t => t.script)).toEqual(['once', 'rest']);
  });

  it('matches on the model, and can say which one it is', async () => {
    const fake = provider([
      { name: 'opus', match: { model: 'opus' }, steps: [{ type: 'done', text: 'I am {{model}}' }] },
      { name: 'any', steps: [{ type: 'done', text: 'I am {{model}} on {{provider}}' }] },
    ]);
    expect(doneOf(await collect(fake.run(request({ model: 'claude-opus-4-8' }), allow))).text).toBe('I am claude-opus-4-8');
    expect(doneOf(await collect(fake.run(request(), allow))).text).toBe('I am default on claude');
  });

  it('works out steps from earlier results and from what it remembers of the conversation', async () => {
    const fake = provider(
      script(
        { type: 'mcp', tool: 'get_task', input: {}, saveAs: 'task' },
        {
          type: 'next',
          steps: async ({ saved, memory, readFile: read }) => {
            const visit = Number(memory.get('visits') ?? 0) + 1;
            memory.set('visits', visit);
            // Braces from other people are not placeholders.
            return [{ type: 'done', text: `${(saved.get('task') as { id: string }).id} {{x}} ${visit} ${await read('none.txt')} ${await read('../none.txt')}` }];
          },
        },
      ),
    );
    const first = await collect(fake.run(request(), allow));
    expect(doneOf(first).text).toBe('t1 {{x}} 1 null null');
    const resumeRef = first[0]?.type === 'session' ? first[0].ref : '';
    expect(doneOf(await collect(fake.run(request({ resumeRef }), allow))).text).toBe('t2 {{x}} 2 null null');
    expect(doneOf(await collect(fake.run(request(), allow))).text).toBe('t3 {{x}} 1 null null');
  });

  it('gives a sign of life every second while it thinks, and can be stopped then', async () => {
    const fake = provider(script({ type: 'think', ms: 60_000 }), { delayScale: 1 });
    const events = await collect(fake.run(request({ signal: AbortSignal.timeout(1500) }), allow));
    expect(events.filter(({ type }) => type === 'alive')).toHaveLength(2);
    expect(doneOf(events).outcome).toBe('interrupted');
  });

  it('fails loudly when nothing matches', async () => {
    const done = doneOf(await collect(provider([]).run(request(), allow)));
    expect(done).toMatchObject({ outcome: 'error', kind: 'other' });
    expect(done.text).toContain('No fake script');
  });
});

describe('abort', () => {
  it('ends a hanging turn as interrupted', async () => {
    const stop = new AbortController();
    const events: AgentEvent[] = [];
    for await (const event of provider(script({ type: 'hang' })).run(request({ signal: stop.signal }), allow)) {
      events.push(event);
      if (event.type === 'session') setTimeout(() => stop.abort(), 20);
    }
    expect(doneOf(events).outcome).toBe('interrupted');
  });

  it('does nothing when aborted before the start', async () => {
    const stop = new AbortController();
    stop.abort();
    const fake = provider(script({ type: 'write', path: 'a.txt', content: 'x' }));
    const events = await collect(fake.run(request({ signal: stop.signal }), allow));
    expect(events.map(e => e.type)).toEqual(['done']);
    expect(doneOf(events).outcome).toBe('interrupted');
    await expect(readFile(join(dir, 'a.txt'))).rejects.toThrow();
  });

  it('cuts off a pending approval and tells the approver', async () => {
    const stop = new AbortController();
    let seen: AbortSignal | undefined;
    const fake = provider(script({ type: 'approval', title: 't', detail: { kind: 'command', command: 'c', cwd: null } }));
    const events = await collect(
      fake.run(request({ signal: stop.signal }), r => {
        seen = r.signal;
        setTimeout(() => stop.abort(), 10);
        return new Promise(() => {});
      }),
    );
    expect(doneOf(events).outcome).toBe('interrupted');
    expect(seen?.aborted).toBe(true);
  });

  it('cuts off a slow tool call', async () => {
    slowTool = 'report_progress';
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const fake = provider(script({ type: 'mcp', tool: 'report_progress', input: { text: 'a' } }));
    const started = Date.now();
    expect(doneOf(await collect(fake.run(request({ signal: stop.signal }), allow))).outcome).toBe('interrupted');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('is what dispose does to running turns of that account', async () => {
    const fake = provider(script({ type: 'hang' }));
    const events: AgentEvent[] = [];
    for await (const event of fake.run(request(), allow)) {
      events.push(event);
      if (event.type === 'session') setTimeout(() => void fake.dispose('acc1'), 10);
    }
    expect(doneOf(events).outcome).toBe('interrupted');
  });
});

describe('effects', () => {
  it('calls the MCP server with the token and reuses saved results', async () => {
    const fake = provider(
      script(
        { type: 'mcp', tool: 'create_task', saveAs: 'a', input: { title: 'T', brief: 'B', acceptance: 'A', role: 'tests' } },
        { type: 'mcp', tool: 'update_task', input: { taskId: '{{a.id}}', priority: 1 } },
      ),
    );
    const events = await collect(fake.run(request({ role: 'lead' }), allow));
    expect(received.map(r => r.name)).toEqual(['create_task', 'update_task']);
    expect(received[1]?.input).toEqual({ taskId: 't1', priority: 1 });
    expect(events.filter(e => e.type === 'tool')).toHaveLength(4);
    expect(doneOf(events).outcome).toBe('ok');
    expect(JSON.stringify([events, fake.turns])).not.toContain(TOKEN);
  });

  it('carries on after a refused tool unless the step is required', async () => {
    failTool = 'report_progress';
    const step = { type: 'mcp', tool: 'report_progress', input: { text: 'a' } } as const;
    const soft = await collect(provider(script(step)).run(request(), allow));
    expect(soft).toContainEqual(expect.objectContaining({ type: 'tool', phase: 'end', ok: false }));
    expect(doneOf(soft).outcome).toBe('ok');
    const hard = await collect(provider(script({ ...step, required: true })).run(request(), allow));
    expect(doneOf(hard)).toMatchObject({ outcome: 'error', kind: 'other' });
  });

  it('ends as a process error, without the token, when the server refuses the connection', async () => {
    const fake = provider(script({ type: 'mcp', tool: 'get_board', input: {} }));
    const events = await collect(fake.run(request({ mcp: { url, token: 'wrong-token' } }), allow));
    expect(doneOf(events)).toMatchObject({ outcome: 'error', kind: 'process' });
    expect(JSON.stringify(events)).not.toContain('wrong-token');
  });

  it('writes inside cwd only, and not at all in a read turn', async () => {
    const write = provider(script({ type: 'write', path: 'sub/a.txt', content: '{{turnId}}' }));
    await collect(write.run(request(), allow));
    expect(await readFile(join(dir, 'sub', 'a.txt'), 'utf8')).toBe('turn1');

    const escape = provider(script({ type: 'write', path: '../escape.txt', content: 'x' }));
    expect(doneOf(await collect(escape.run(request(), allow)))).toMatchObject({ outcome: 'error' });

    const read = provider(script({ type: 'write', path: 'b.txt', content: 'x' }));
    const events = await collect(read.run(request({ access: 'read' }), allow));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', phase: 'end', ok: false }));
    await expect(readFile(join(dir, 'b.txt'))).rejects.toThrow();
  });

  it('asks about a command in the folder of its turn', async () => {
    const asked: unknown[] = [];
    const fake = provider(script({ type: 'approval', title: 't', detail: { kind: 'command', command: 'c', cwd: null, shell: 'bash' } }));
    await collect(fake.run(request(), async ({ detail }) => (asked.push(detail), 'allow')));
    expect(asked).toEqual([{ kind: 'command', command: 'c', cwd: request().cwd, shell: 'bash' }]);
  });

  it.each(['allow', 'deny'] as const)('follows the %s branch of an approval', async answer => {
    const asked: ApprovalRequest[] = [];
    const fake = provider(
      script({
        type: 'approval',
        title: 'Run it',
        detail: { kind: 'command', command: 'x', cwd: null },
        allowed: [{ type: 'done', text: 'allow' }],
        denied: [{ type: 'done', text: 'deny' }],
      }),
    );
    const events = await collect(
      fake.run(request(), async r => {
        asked.push(r);
        return answer;
      }),
    );
    expect(asked).toMatchObject([{ turnId: 'turn1', title: 'Run it' }]);
    expect(doneOf(events).text).toBe(answer);
  });

  it('never asks in a full turn', async () => {
    const fake = provider(
      script({ type: 'approval', title: 't', detail: { kind: 'command', command: 'c', cwd: null } }),
    );
    const events = await collect(
      fake.run(request({ access: 'full' }), () => Promise.reject(new Error('asked'))),
    );
    expect(doneOf(events).outcome).toBe('ok');
  });

  it('reports quota and remembers it for readQuota', async () => {
    const fake = provider(
      script({ type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 91, resetsInMs: 1000 }] }),
      { clock: () => 5000 },
    );
    const events = await collect(fake.run(request(), allow));
    const window = { label: '5h', minutes: 300, usedPct: 91, resetsAt: 6000, model: null };
    expect(events).toContainEqual({ type: 'quota', windows: [window] });
    const read = await fake.readQuota(account());
    expect(read).toContainEqual(window);
    expect(read.every(w => quotaWindowSchema.safeParse(w).success)).toBe(true);
  });

  it('refuses a write turn when the sandbox needs setup', async () => {
    const fake = provider(script({ type: 'done', text: 'x' }), { provider: 'codex', sandbox: 'needs_setup' });
    const acc = account({ provider: 'codex' });
    expect(doneOf(await collect(fake.run(request({ account: acc }), allow)))).toMatchObject({ kind: 'sandbox' });
    expect(await fake.sandbox(acc)).toEqual({ state: 'needs_setup', note: expect.any(String) });
    expect(await fake.setUpSandbox(acc, 'unelevated')).toEqual({ state: 'ready', note: null });
    expect(doneOf(await collect(fake.run(request({ account: acc }), allow))).outcome).toBe('ok');
  });
});

describe('models', () => {
  it.each(['claude', 'codex'] as const)('lists believable ones for %s', async name => {
    const models = await provider([], { provider: name }).listModels(account({ provider: name }));
    expect(models).toEqual(sampleModels[name]);
    expect(modelInfoSchema.array().safeParse(models).success).toBe(true);
    expect(models.filter(({ isDefault }) => isDefault)).toHaveLength(1);
  });

  it('can be changed for all or for one account, and can fail', async () => {
    const [opus, fable] = sampleModels.claude;
    const fake = provider([], { models: [opus!] });
    expect(await fake.listModels(account())).toEqual([opus]);
    fake.setModels('acc1', [fable!]);
    expect(await fake.listModels(account())).toEqual([fable]);
    fake.setModels('acc1', null);
    await expect(fake.listModels(account())).rejects.toMatchObject({ code: 'unavailable' });
    expect(await fake.listModels(account({ id: 'acc2' }))).toEqual([opus]);
  });
});

describe('sign-in', () => {
  it('is signed out until sign-in finishes, and stays so for a new instance', async () => {
    const fake = provider([], { signInDelayMs: 5 });
    expect(await fake.whoAmI(account())).toBeNull();
    const signIn = await fake.startSignIn(account(), 'browser');
    expect(await signIn.finished).toBe(true);
    const identity = await fake.whoAmI(account());
    expect(identity?.label).toContain('acc1');
    expect(await provider([]).whoAmI(account())).toEqual(identity);
    await fake.signOut(account());
    expect(await fake.whoAmI(account())).toBeNull();
    const done = doneOf(await collect(fake.run(request(), allow)));
    expect(done).toMatchObject({ outcome: 'error', kind: 'auth' });
  });

  it('can be cancelled', async () => {
    const fake = provider([], { signInDelayMs: 60_000 });
    const signIn = await fake.startSignIn(account(), 'browser');
    signIn.cancel();
    expect(await signIn.finished).toBe(false);
    expect(await fake.whoAmI(account())).toBeNull();
  });

  it('accepts a key without keeping it', async () => {
    const fake = provider([]);
    await fake.signInWithKey(account({ auth: 'api_key' }), 'sk-test-value');
    expect(await fake.whoAmI(account())).not.toBeNull();
    expect(await readFile(join(dir, 'home', 'fake-login.json'), 'utf8')).not.toContain('sk-test-value');
  });
});

describe('demo scripts', () => {
  it('chats without needing an MCP server', async () => {
    const fake = provider(chattyDemo());
    const events = await collect(fake.run(request({ mcp: { url: 'http://127.0.0.1:1/mcp', token: 'x' } }), allow));
    expect(doneOf(events).outcome).toBe('ok');
  });

  it('does what the newest message says, although one from a stopped turn comes with it', async () => {
    const fake = provider(chattyDemo());
    const run = async (prompt: string) => {
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 1000).unref();
      const done = doneOf(await collect(fake.run(request({ prompt, signal: stop.signal }), allow)));
      return [fake.turns.at(-1)!.script, done.outcome];
    };
    const repeat = 'The owner wrote (may be a repeat: a turn that read it before did not finish):\n> /demo hang';

    expect(await run(repeat)).toEqual(['demo-hang', 'interrupted']);
    expect(await run(`${repeat}\n\nThe owner wrote:\n> Go on`)).toEqual(['demo-chatty', 'ok']);
    expect(await run(`${repeat}\n\nThe owner wrote:\n> Now\n> /demo error`)).toEqual(['demo-error', 'error']);
  });
});
