import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIRECT_ROLE, LEAD_ROLE, MAX_START_FAILURES, roleAddress, type AgentEvent, type Approve, type DoneEvent, type Id, type TurnRequest } from '@orc/contracts';
import { openStore } from '@orc/db';
import type { FakeScript } from '@orc/provider-fake';
import type { Core } from './core.ts';
import { startBench, testPlatform, waitFor, type Bench } from './testing/bench.ts';
import { createApprovals } from './turns/approvals.ts';
import { createPictures } from './pictures/pictures.ts';
import { placesOf, type TurnProviders } from './places.ts';
import { createOutputs } from './turns/outputs.ts';
import { createRunner, type Runner, type TurnEnd } from './turns/runner.ts';
import { createTextStream } from './turns/texts.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench | null = null;
afterEach(async () => {
  await bench?.stop();
  bench = null;
});

const setModel = (one: Bench, model: string | null) =>
  one.browser.call('saveRole', {
    params: { id: one.projectId, name: LEAD_ROLE },
    body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId: one.accountId, rank: 0, model }] },
  });
const leadWait = (one: Bench) => one.app.store.read.project(one.projectId)?.leadWait[0];

describe('a silent turn', () => {
  it('ends as a failure that a person understands', async () => {
    bench = await startBench([{ name: 'hang', steps: [{ type: 'text', text: 'Hm' }, { type: 'hang' }] }], { overrides: { silenceMs: 150 } });
    await bench.say('Go');
    const [end] = await waitFor('the end', () => bench!.events('turn.ended').length > 0 && bench!.events('turn.ended'));
    expect(end?.payload).toMatchObject({ outcome: 'error', errorKind: 'process', reason: expect.stringMatching(/^The agent gave no sign of life for .*, so it was stopped$/) });
  });

  it('goes on while the agent thinks, uses a tool or waits for the owner', async () => {
    const busy: FakeScript = {
      name: 'busy',
      steps: [
        { type: 'tool', name: 'Bash', summary: 'npm test', ms: 700 },
        { type: 'approval', title: 'Run', detail: { kind: 'command', command: 'ls', cwd: null }, allowed: [{ type: 'delay', ms: 100 }, { type: 'text', text: 'Done' }] },
      ],
    };
    bench = await startBench([busy], { overrides: { silenceMs: 300 } });
    await bench.say('Go');
    const { id } = await waitFor('the question', () => bench!.app.store.read.pendingApprovals({})[0]);
    await sleep(700);
    await bench.browser.call('decideApproval', { params: { id }, body: { decision: 'allow' } });
    const [end] = await waitFor('the end', () => bench!.events('turn.ended').length > 0 && bench!.events('turn.ended'));
    expect(end?.payload).toMatchObject({ outcome: 'ok' });
  });

  it('counts a bare sign of life', async () => {
    bench = await startBench([{ name: 'think', steps: [{ type: 'think', ms: 2500 }, { type: 'text', text: 'Got it' }] }], { overrides: { silenceMs: 1500 } });
    await bench.say('Go');
    const [end] = await waitFor('the end', () => bench!.events('turn.ended').length > 0 && bench!.events('turn.ended'));
    expect(end?.payload).toMatchObject({ outcome: 'ok' });
  });
});

describe('what an end says about the account', () => {
  it('stops only the model that reached its limit', async () => {
    bench = await startBench([{ name: 'limit', match: { model: 'opus' }, steps: [{ type: 'limit', resetsInMs: 3_600_000, model: 'opus' }] }, { name: 'ok', steps: [{ type: 'text', text: 'Hi' }] }], { delayScale: 0 });
    await setModel(bench, 'claude-opus-9');
    await bench.say('Go');
    await waitFor('the wait', () => leadWait(bench!)?.code === 'quota');
    expect(leadWait(bench)?.text).toMatch(/100% for opus, resets/);
    expect(bench.app.store.read.account(bench.accountId)).toMatchObject({ limitedUntil: null, limitStrikes: 0 });
    expect(bench.app.store.read.quotaReadings(bench.accountId)).toMatchObject([{ model: 'opus', usedPct: 100, source: 'limit' }]);

    await setModel(bench, 'claude-sonnet-9');
    await waitFor('the other model', () => bench!.events('turn.ended').some(event => event.type === 'turn.ended' && event.payload.outcome === 'ok'));
  });

  it('fills the window the provider named, so that its next report replaces that', async () => {
    const window = (usedPct: number) => ({ type: 'quota' as const, windows: [{ label: 'weekly-opus', minutes: 10_080, usedPct, resetsInMs: 9_000_000, model: 'opus' }] });
    bench = await startBench([{ name: 'limit', steps: [window(80), { type: 'limit', resetsInMs: null, model: 'opus' }] }], { delayScale: 0 });
    await bench.say('Go');
    await waitFor('the end', () => bench!.events('turn.ended').length > 0);
    expect(bench.app.store.read.quotaReadings(bench.accountId)).toMatchObject([{ label: 'weekly-opus', minutes: 10_080, usedPct: 100, resetsAt: null }]);
  });

  const broken: FakeScript = { name: 'broken', match: { model: 'big' }, steps: [{ type: 'crash' }] };
  /** Each failure pauses the Manager after two, so the owner writes again. */
  const failUntilBlocked = async (one: Bench) => {
    await setModel(one, 'big');
    await one.say('Go');
    await waitFor('the pause', () => one.events('lead.paused').length === 1);
    await one.say('Again');
    await waitFor('the second pause', () => one.events('lead.paused').length === 2);
    await one.browser.call('resumeLead', { params: { id: one.projectId } });
    await waitFor('the block', () => leadWait(one)?.code === 'start_failures');
    expect(one.events('turn.started')).toHaveLength(MAX_START_FAILURES);
    expect(one.app.store.read.accountView(one.accountId)?.blocked).toMatchObject([{ model: 'big', reason: expect.any(String) }]);
    const told = one.events('account.updated').at(-1);
    expect(told?.type === 'account.updated' && told.payload.account.blocked).toHaveLength(1);
  };

  it('blocks an account and model that fail to start again and again, until the owner has checked it', async () => {
    bench = await startBench([broken, { name: 'ok', steps: [{ type: 'text', text: 'Hi' }] }], { delayScale: 0 });
    await failUntilBlocked(bench);
    expect((await bench.browser.call('refreshAccount', { params: { id: bench.accountId } })).blocked).toEqual([]);
    await waitFor('the next try', () => bench!.events('turn.started').length > MAX_START_FAILURES);
  });

  it('lifts the block when another copy of the program is chosen', async () => {
    bench = await startBench([broken], { delayScale: 0 });
    await failUntilBlocked(bench);
    // Not through the route, which would look for the program.
    bench.app.store.tx(w => w.saveSettings({ machine: { programs: { claude: 'C:/nowhere/claude' } } }));
    await bench.browser.call('updateMachineSettings', { body: { programs: { claude: null } } });
    expect(bench.app.store.read.accountView(bench.accountId)?.blocked).toEqual([]);
  });

  it('counts from the start after a turn that worked, and never one that had said something', async () => {
    const fails = (times: number): FakeScript => ({ name: `fails-${times}`, times, steps: [{ type: 'crash' }] });
    bench = await startBench([fails(1), { name: 'ok', times: 1, steps: [{ type: 'text', text: 'Hi' }] }, fails(2), { name: 'late', steps: [{ type: 'crash', partialText: 'I was ab' }] }], { delayScale: 0 });
    await bench.say('Go');
    await waitFor('the answer', () => bench!.events('turn.ended').length === 2);
    await bench.say('More');
    await waitFor('the pause', () => bench!.events('lead.paused').length === 1);
    await bench.say('Again');
    await waitFor('the second pause', () => bench!.events('lead.paused').length === 2);
    expect(bench.app.store.read.accountView(bench.accountId)?.blocked).toEqual([]);
  });

  it('says in the turn itself which account has to be signed in again', async () => {
    bench = await startBench([{ name: 'auth', steps: [{ type: 'error', kind: 'auth', text: 'token rejected' }] }], { delayScale: 0 });
    await bench.say('Go');
    const [end] = await waitFor('the end', () => bench!.events('turn.ended').length > 0 && bench!.events('turn.ended'));
    expect(end?.payload).toMatchObject({ errorKind: 'auth', reason: '"Claude" is no longer signed in. Sign in again in the settings. The provider said: token rejected' });
    expect(bench.app.store.read.account(bench.accountId)?.status).toBe('expired');
  });
});

describe('the to-do list of an agent', () => {
  const planned: FakeScript = {
    name: 'planned',
    steps: [{ type: 'todo', steps: [{ text: 'Read', state: 'done' }, { text: 'Build', state: 'doing' }] }, { type: 'text', text: 'Hm' }, { type: 'hang' }],
  };
  const chat = (one: Bench) => one.app.store.read.sessionViews({ projectId: one.projectId, archived: false }).find(session => session.role === DIRECT_ROLE);

  it('is with its session while it works and after a stop, and the project can do without', async () => {
    bench = await startBench([planned], { delayScale: 0 });
    const one = bench;
    const set = (body: { mode: 'direct' } | { agentTodos: boolean }) => one.browser.call('updateProject', { params: { id: one.projectId }, body });
    const send = (body: string) => one.browser.call('sendMessage', { params: { id: one.projectId }, body: { idempotencyKey: `message-${body}`, to: roleAddress(DIRECT_ROLE), body, mode: 'queue' } });
    await set({ mode: 'direct' });
    await send('Go');
    const { id } = await waitFor('the list', () => (chat(one)?.todo ? chat(one) : undefined));
    expect(chat(one)).toMatchObject({ runningTurn: { id: chat(one)!.todo!.turnId }, todo: { steps: [{ text: 'Read', state: 'done' }, { text: 'Build', state: 'doing' }] } });
    await one.browser.call('interruptSession', { params: { id } });
    await waitFor('the stop', () => chat(one)?.runningTurn === null);
    expect(chat(one)!.todo!.steps).toHaveLength(2);

    await set({ agentTodos: false });
    await send('Again');
    expect((await waitFor('two turns', () => (one.fakes.claude.turns.length > 1 ? one.fakes.claude.turns : undefined))).map(({ request }) => request.hasTodo)).toEqual([true, undefined]);
  });
});

describe('the tokens of a turn', () => {
  it('are stored with it, also when it was stopped, and stay unknown when the provider names none', async () => {
    const usage = { inputTokens: 1, cachedTokens: 20, cacheWriteTokens: 300, outputTokens: 4000 };
    const ends: DoneEvent[] = [
      { type: 'done', outcome: 'ok', text: 'Fine', usage },
      { type: 'done', outcome: 'interrupted', text: 'Stopped', usage },
      { type: 'done', outcome: 'ok', text: 'Fine' },
    ];
    bench = await startBench([]);
    bench.fakes.claude.run = async function* () {
      yield ends.shift() ?? { type: 'done', outcome: 'ok', text: 'Fine' };
    };
    const ended = () => bench!.events('turn.ended');
    for (const count of [1, 2, 3]) {
      if (ended().length < count) await bench.say('Go');
      await waitFor(`end ${count}`, () => ended().length >= count);
    }
    const nothing = { inputTokens: null, cachedTokens: null, cacheWriteTokens: null, outputTokens: null };
    // A stop that nobody wanted is tried again by itself, so there can be more.
    const turns = ended().slice(0, 3).map(event => event.type === 'turn.ended' && bench!.app.store.read.turn(event.payload.turnId));
    expect(turns).toMatchObject([{ state: 'ok', ...usage }, { state: 'interrupted', ...usage }, { state: 'ok', ...nothing }]);
  });
});

describe('how full a chat is', () => {
  it('is what the last turn said, and a turn that is cut short keeps what it could not tell', async () => {
    const context = { used: 1200, window: 200_000 };
    const later = { used: 800, window: 200_000 };
    const unknown = { used: null, window: null };
    const busy = { type: 'done', outcome: 'error', kind: 'overloaded', text: 'Busy' } as const;
    const ends: DoneEvent[] = [
      { type: 'done', outcome: 'ok', text: 'Fine', context },
      // Cut short before anything named the room.
      { ...busy, context: { used: 1500, window: null } },
      { type: 'done', outcome: 'ok', text: 'Fine', context: later },
      // Cut short right after the history was summed up.
      { ...busy, context: null },
      { type: 'done', outcome: 'ok', text: 'Fine' },
    ];
    bench = await startBench([]);
    bench.fakes.claude.run = async function* () {
      yield { type: 'session', ref: 'chat' };
      yield ends.shift() ?? { type: 'done', outcome: 'ok', text: 'Fine' };
    };
    const seen: unknown[] = [];
    for (const count of [1, 2, 3, 4, 5]) {
      // An overloaded one is tried again by itself, after a wait.
      if (count !== 3 && count !== 5) await bench.say('Go');
      await waitFor(`end ${count}`, () => bench!.events('turn.ended').length >= count);
      seen.push(bench.app.store.read.sessionView(bench.sessionId())?.context);
    }
    const at = expect.any(Number);
    expect(seen).toEqual([{ ...context, at }, { used: 1500, window: 200_000, at }, { ...later, at }, unknown, unknown]);
    // The page only learns it from an event.
    const told = bench.events('session.updated').map(event => event.type === 'session.updated' && event.payload.session.context);
    expect(told.at(-1)).toEqual(unknown);
  });

  it('keeps what fills it without secrets, only for as long as it holds, and when it was last summed up', async () => {
    const part = (name: string) => ({ id: 'mcp_tools', kind: 'used' as const, name: 'MCP tools', size: 900, items: [{ name, size: 900 }], itemCount: 1 });
    const ends: DoneEvent[] = [
      { type: 'done', outcome: 'ok', text: 'Fine', compactedAt: 5, context: { used: 900, window: 200_000, compactAt: 167_000, parts: [part(`ghp_${'a'.repeat(30)}`)] } },
      { type: 'done', outcome: 'ok', text: 'Fine', context: { used: 1000, window: 200_000 } },
    ];
    bench = await startBench([]);
    bench.fakes.claude.run = async function* () {
      yield { type: 'session', ref: 'chat' };
      yield ends.shift()!;
    };
    const seen: unknown[] = [];
    for (const count of [1, 2]) {
      await bench.say('Go');
      await waitFor(`end ${count}`, () => bench!.events('turn.ended').length >= count);
      seen.push(bench.app.store.read.sessionView(bench.sessionId())?.context);
    }
    const at = expect.any(Number);
    expect(seen).toEqual([
      { used: 900, window: 200_000, compactAt: 167_000, parts: [part('[redacted]')], at, compactedAt: 5 },
      { used: 1000, window: 200_000, at, compactedAt: 5 },
    ]);
  });
});

describe('who stopped a turn', () => {
  /** Like Codex: stopping a turn ends the program, and with it the other turns of the account. */
  const sharedProgram = () => {
    const programs = new Map<Id, AbortController>();
    return async function* (request: TurnRequest, _: Approve): AsyncGenerator<AgentEvent> {
      const { id } = request.account;
      const program = programs.get(id) ?? new AbortController();
      programs.set(id, program);
      request.signal.addEventListener('abort', () => program.abort(), { once: true });
      if (!program.signal.aborted) await new Promise(done => program.signal.addEventListener('abort', done, { once: true }));
      yield { type: 'done', outcome: 'interrupted', text: request.signal.aborted ? 'Stopped' : 'The program was ended' };
    };
  };

  it('tells a wanted stop, a stop of a neighbour and an unexplained one apart', async () => {
    bench = await startBench([]);
    const { dir, repo, projectId } = bench;
    await bench.app.stop();
    const store = openStore(`${dir}/data/minion.db`);
    let ids = 0;
    const core: Core = { store, platform: testPlatform(dir), clock: Date.now, newId: () => `id-${++ids}`, log: () => {}, dataDir: dir };
    const run = sharedProgram();
    const provider = { ...bench.fakes.claude, run };
    const runner: Runner = createRunner({
      core,
      providersOn: placesOf<TurnProviders>({ claude: provider, codex: provider }, () => null),
      approvals: createApprovals(core),
      outputs: createOutputs(core),
      pictures: createPictures(core),
      texts: createTextStream(store, Date.now, () => {}),
      mcpUrl: () => 'http://127.0.0.1:1/mcp',
      onCount: () => {},
    });
    const ends = new Map<Id, TurnEnd>();
    const begin = (sessionId: Id, accountId: Id) => {
      const launch = store.tx(w => {
        const at = Date.now();
        w.createTask({ id: `task-${sessionId}`, projectId, role: 'developer', title: sessionId, brief: 'x', acceptance: 'x', createdAt: at });
        w.createSession({ id: sessionId, projectId, taskId: `task-${sessionId}`, role: 'developer', accountId, title: 'S', createdAt: at });
        return runner.begin(w, {
          sessionId, prompt: 'x', messageIds: [], instructions: '', cwd: repo, access: 'read', model: null,
          onEnd: (_w, end) => void ends.set(sessionId, end),
        });
      });
      launch();
    };
    store.tx(w => {
      if (!w.role(projectId, 'developer')) w.saveRole(projectId, 'developer', { title: 'D', access: 'write', instructions: '', bindings: [] });
      for (const id of ['x', 'y']) w.createAccount({ id, alias: id, provider: 'codex', auth: 'subscription', homeDir: `${dir}/${id}`, sandbox: 'ready', createdAt: Date.now() });
    });
    begin('one', 'x');
    begin('two', 'x');
    begin('three', 'y');
    await sleep(20);
    runner.stop('one', 'Stopped by the owner');
    await waitFor('both ends', () => ends.size === 2);
    expect(ends.get('one')).toMatchObject({ outcome: 'interrupted', stoppedBy: 'asked', reason: 'Stopped by the owner' });
    expect(ends.get('two')).toMatchObject({ outcome: 'interrupted', stoppedBy: 'shared', reason: 'The program was ended' });

    await runner.stopAll('Closed');
    expect(ends.get('three')).toMatchObject({ stoppedBy: 'asked' });

    // The program of this account is gone without any stop of ours.
    provider.run = async function* () {
      yield { type: 'done', outcome: 'interrupted', text: 'Ended early' };
    };
    store.tx(w => w.createAccount({ id: 'z', alias: 'z', provider: 'codex', auth: 'subscription', homeDir: `${dir}/z`, sandbox: 'ready', createdAt: Date.now() }));
    begin('four', 'z');
    await waitFor('its end', () => ends.has('four'));
    expect(ends.get('four')).toMatchObject({ outcome: 'interrupted', stoppedBy: null, reason: 'Ended early' });
    store.close();
  });
});
