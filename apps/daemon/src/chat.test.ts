import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_MODEL, applyTurnText, LEAD_ROLE, MESSAGE_BATCH_MS, type StoredEvent } from '@orc/contracts';
import { chattyDemo, type FakeScript } from '@orc/provider-fake';
import { newKey, send, startBench, waitFor, type Bench, type Page } from './testing/bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
afterEach(async () => {
  await bench?.stop();
});

const ended = (count = 1) => waitFor(`${count} ended turns`, () => bench.events('turn.ended').length >= count && bench.events('turn.ended'));
const items = async () => (await bench.browser.call('timeline', { params: { id: bench.sessionId() } })).items;

/** What a page shows for each text block, built only from the events it got. */
const textOf = (events: StoredEvent[]): Record<string, string> => {
  const blocks = new Map<string, { text: string; final: boolean }>();
  for (const event of events) {
    if (event.type === 'turn.text') blocks.set(event.payload.block, applyTurnText(blocks.get(event.payload.block), event.payload));
  }
  return Object.fromEntries([...blocks].map(([block, { text }]) => [block, text]));
};
const expectGapless = (page: Page, after: number) => {
  const seqs = page.events().map(event => event.seq);
  expect(seqs).toEqual(seqs.map((_, i) => after + 1 + i));
};

const LONG = 'A long answer that arrives in many small pieces, one after the other. '.repeat(6).trim();
const slow: FakeScript = {
  name: 'slow',
  steps: [
    { type: 'tool', name: 'Read', summary: 'README.md' },
    { type: 'text', text: LONG, chunkSize: 10, chunkDelayMs: 25 },
  ],
};
const hang: FakeScript = { name: 'hang', times: 1, steps: [{ type: 'text', text: 'Starting' }, { type: 'text', text: 'and waiting for', chunkSize: 4 }, { type: 'hang' }] };
const hello: FakeScript = { name: 'hello', steps: [{ type: 'text', text: 'Hello owner' }] };

describe('a chat turn', () => {
  it('goes from message to stored answer', async () => {
    bench = await startBench([slow]);
    const message = await bench.say('What is this project?');
    expect(message).toMatchObject({ sender: 'owner', recipient: 'lead', deliveredTurn: null });
    await ended();

    const [turn] = bench.fakes.claude.turns;
    expect(turn?.request).toMatchObject({ access: 'read', cwd: expect.stringMatching(/repo$/) });
    expect(turn?.request.prompt).toContain('The owner wrote:\n> What is this project?');
    expect(turn?.request.resumeRef).toBeUndefined();
    expect(turn?.request.env.ANTHROPIC_API_KEY).toBeUndefined();

    expect((await items()).map(item => item.kind)).toEqual(['message', 'turn', 'tool', 'message']);
    const [question, turnRow, tool, answer] = await items();
    expect(question).toMatchObject({ message: { body: 'What is this project?', deliveredTurn: expect.any(String) } });
    expect(turnRow).toMatchObject({ state: 'ok', reason: null });
    expect(tool).toMatchObject({ name: 'Read', status: 'ok' });
    // The answer stands in place of its text block.
    expect(answer).toMatchObject({ message: { sender: 'lead', recipient: 'owner', body: LONG, badge: 'update' } });

    // About 42 pieces in 1 s, stored in steps of 100 ms.
    const pieces = bench.events('turn.text').filter(event => event.type === 'turn.text' && !event.payload.final);
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.length).toBeLessThan(20);

    const { sessions } = await bench.browser.call('listSessions', { params: { id: bench.projectId } });
    expect(sessions).toMatchObject([{ title: 'What is this project?', runningTurn: null }]);
    const { sessions: found } = await bench.browser.call('listSessions', { params: { id: bench.projectId }, query: { q: 'nothing like it' } });
    expect(found).toEqual([]);
  });

  it('resumes the conversation, adds up the cost, and forgets the token of each turn', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    await bench.say('One');
    await ended(1);
    await bench.say('Two');
    await ended(2);
    const { turns } = bench.fakes.claude;
    expect(turns[1]?.request.resumeRef).toBe(bench.app.store.read.session(bench.sessionId())?.providerRef);
    expect(turns[1]?.request.prompt).not.toContain('One');
    expect(bench.events('turn.ended')).toMatchObject([{ payload: { costUsd: 0.01 } }, { payload: { costUsd: 0.01 } }]);
    expect(bench.app.store.read.session(bench.sessionId())).toMatchObject({ costTotalUsd: 0.02, tokenHash: null });
  });

  it('returns the first message for a repeated key, and does nothing twice', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    const key = newKey();
    const first = await bench.say('Only once', 'queue', key);
    await ended();
    const again = await bench.say('Only once', 'interrupt', key);
    expect(again.id).toBe(first.id);
    await sleep(100);
    expect(bench.events('turn.started')).toHaveLength(1);
  });

  it('pages through the transcript', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    for (let i = 1; i <= 3; i++) {
      await bench.say(`Message ${i}`);
      await ended(i);
    }
    const all = await items();
    const id = bench.sessionId();
    const newest = await bench.browser.call('timeline', { params: { id }, query: { limit: 4 } });
    const older = await bench.browser.call('timeline', { params: { id }, query: { limit: 200, before: newest.nextBefore as number } });
    expect([...older.items, ...newest.items]).toEqual(all);
    expect(older.nextBefore).toBeNull();
  });

  it('keeps secrets out of everything that is stored, also when they arrive in pieces', async () => {
    const secret = `sk-ant-api03-${'aB3_-'.repeat(8)}`;
    bench = await startBench([
      {
        name: 'leak',
        steps: [
          { type: 'tool', name: 'Bash', summary: `curl -H "x-api-key: ${secret}"` },
          { type: 'text', text: `The key is ${secret} and more.`, chunkSize: 5, chunkDelayMs: 30 },
          { type: 'error', text: `Failed with ${secret}` },
        ],
      },
    ]);
    await bench.say('Go');
    await ended();
    const log = JSON.stringify(bench.events());
    expect(log).not.toContain(secret);
    expect(log).not.toContain('sk-ant');
    expect(log).toContain('The key is [redacted] and more.');
  });
});

describe('the event stream', () => {
  it('continues in the middle of a turn without a gap or a repeat', async () => {
    bench = await startBench([slow]);
    const { epoch } = bench.app.store;
    const always = await bench.browser.open(0, epoch);
    await bench.say('Go');

    // A page that loses its connection again and again, and continues where it was.
    const seen: StoredEvent[] = [];
    let after = 0;
    while (bench.events('turn.ended').length === 0) {
      const page = await bench.browser.open(after, epoch);
      await waitFor('some events', () => page.events().length > 2 || bench.events('turn.ended').length > 0);
      page.close();
      expectGapless(page, after);
      seen.push(...page.events());
      after = seen.at(-1)?.seq ?? after;
    }
    const last = await bench.browser.open(after, epoch);
    await waitFor('the rest', () => last.frames.some(frame => frame.t === 'caught_up'));
    seen.push(...last.events());

    expect(seen).toEqual(bench.events());
    expect(Object.values(textOf(seen))).toEqual([LONG]);
    await waitFor('the open page', () => always.events().length === seen.length);
    expectGapless(always, 0);
    expect(always.frames[0]).toMatchObject({ t: 'hello', epoch });
  });

  it('shows the same text in a transcript loaded mid-turn plus the events after it', async () => {
    bench = await startBench([slow]);
    await bench.say('Go');
    await waitFor('some text', () => bench.events('turn.text').length >= 3);
    const page = await bench.browser.call('timeline', { params: { id: bench.sessionId() } });
    const stream = await bench.browser.open(page.seq, bench.app.store.epoch);
    await ended();
    const row = page.items.find(item => item.kind === 'text');
    if (row?.kind !== 'text') throw new Error('No text yet');
    expect(row.final).toBe(false);
    const rest = await waitFor('the final text', () => {
      const texts = stream.events().filter(event => event.type === 'turn.text');
      return texts.at(-1)?.payload.final && texts;
    });
    const pieces = rest.map(event => event.payload);
    // The final text comes in place of pieces that were still waiting, so the last words may be missing here.
    const live = row.text + pieces.filter(piece => !piece.final).map(piece => piece.text).join('');
    expect(live.length).toBeGreaterThan(row.text.length);
    expect(LONG.startsWith(live)).toBe(true);
    expect(pieces.reduce(applyTurnText, row)).toEqual({ text: LONG, final: true });
  });

  it('asks a page to load everything again when it cannot continue', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    const { epoch, read } = bench.app.store;
    for (const [after, of, why] of [
      [0, 'another-database', 'epoch'],
      [read.latestSeq() + 1, epoch, 'pruned'],
    ] as const) {
      const page = await bench.browser.open(after, of);
      await page.closed;
      expect(page.frames.map(frame => frame.t)).toEqual(['hello', 'resync']);
      expect(page.frames[1]).toMatchObject({ why });
    }
  });

  it('sends a page away that does not read, and serves the others', async () => {
    bench = await startBench([hello], { overrides: { hub: { maxBufferBytes: 200_000, closeGraceMs: 60_000 } } });
    const { epoch, read } = bench.app.store;
    const slowPage = await bench.browser.open(read.latestSeq(), epoch);
    const quickPage = await bench.browser.open(read.latestSeq(), epoch);
    await waitFor('both live', () => [slowPage, quickPage].every(page => page.frames.some(frame => frame.t === 'caught_up')));
    // It reads on only after all messages, so it must not be cut off before.
    slowPage.raw.pause();
    for (let i = 0; i < 300; i++) await bench.say('x'.repeat(50_000));
    slowPage.raw.resume();
    await slowPage.closed;
    expect(slowPage.frames.at(-1)).toEqual({ t: 'resync', why: 'slow_client' });
    expect(quickPage.isClosed()).toBe(false);
  });
});

describe('stopping and errors', () => {
  it('pauses the lead before the turn ends, keeps it paused, and a message goes on', async () => {
    bench = await startBench([hang, hello]);
    await bench.say('Do something long');
    await waitFor('text', () => bench.events('turn.text').some(event => event.type === 'turn.text' && event.payload.text.includes('waiting')));
    expect(await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } })).toEqual({ interrupted: true });
    const [end] = await ended();
    const paused = bench.events('lead.paused')[0];
    expect(paused?.seq).toBeLessThan(end?.seq ?? 0);
    expect(end?.payload).toMatchObject({ outcome: 'interrupted', reason: 'Stopped by the owner' });

    // Its message is unread again, but nothing starts by itself, also not after a restart.
    await bench.restart();
    await sleep(150);
    expect(bench.events('turn.started')).toHaveLength(1);
    const snapshot = await bench.browser.call('snapshot', { params: { id: bench.projectId } });
    expect(snapshot.project.leadPausedReason).toBe('Stopped by you');
    expect(snapshot.queuedMessages.map(message => message.body)).toEqual(['Do something long']);
    expect(await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } })).toEqual({ interrupted: false });

    await bench.say('Do this instead');
    const turns = await waitFor('the next turn', () => bench.events('turn.started').length > 1 && bench.events('turn.started'));
    expect(turns[1]?.payload).toMatchObject({ messageIds: [expect.any(String), expect.any(String)] });
  });

  it('interrupts with a message and starts again with both messages and a warning', async () => {
    bench = await startBench([hang, hello]);
    await bench.say('First');
    await waitFor('the turn', () => bench.events('turn.text').length > 0);
    await bench.say('Stop that, second', 'interrupt');
    await ended(2);
    const prompt = bench.fakes.claude.turns[1]?.request.prompt ?? '';
    expect(prompt).toContain('Your last turn was interrupted');
    expect(prompt).toMatch(/may be a repeat.*\n> First[\s\S]*The owner wrote:\n> Stop that, second/);
    expect(bench.events('lead.paused')).toEqual([]);
  });

  it('says what cut the Manager short when it pauses after three restarts', async () => {
    bench = await startBench([hang]);
    await bench.say('Go');
    for (const turn of [1, 2, 3]) {
      await waitFor(`turn ${turn}`, () => bench.events('turn.started').length === turn);
      await bench.restart();
    }
    const [paused] = await waitFor('the pause', () => bench.events('lead.paused').length > 0 && bench.events('lead.paused'));
    expect(paused).toMatchObject({ payload: { reason: expect.stringMatching(/^The Manager was interrupted 3 times in a row\. The last time: ./) } });
    expect(bench.events('turn.started')).toHaveLength(3);
  });

  it('tries a failed turn once more, then pauses with the reason', async () => {
    bench = await startBench([{ name: 'broken', steps: [{ type: 'crash', partialText: 'I was ab' }] }], { delayScale: 0 });
    await bench.say('Go');
    await waitFor('the pause', () => bench.events('lead.paused').length > 0);
    await sleep(100);
    expect(bench.events('turn.started')).toHaveLength(2);
    expect(bench.events('lead.paused')).toMatchObject([{ payload: { reason: expect.stringContaining('failed 2 times in a row: The provider program stopped') } }]);
    expect((await items()).filter(item => item.kind === 'text')).toMatchObject([{ text: 'I was ab', final: false }, { text: 'I was ab', final: false }]);
  });

  it('waits for a limited account, says until when, and marks a lost login', async () => {
    bench = await startBench(
      [
        { name: 'limit', times: 1, steps: [{ type: 'limit', resetsInMs: 3_600_000 }] },
        { name: 'auth', steps: [{ type: 'error', kind: 'auth', text: 'Signed out' }] },
      ],
      { delayScale: 0 },
    );
    await bench.say('Go');
    const project = await waitFor('the wait', () => {
      const found = bench.app.store.read.project(bench.projectId);
      return found?.leadWait[0]?.code === 'limit' && found;
    });
    expect(project.leadWait[0]?.text).toContain('Claude reached its limit');
    expect(bench.app.store.read.account(bench.accountId)?.limitedUntil).toBeGreaterThan(Date.now() + 3_500_000);

    bench.app.store.tx(w => {
      w.updateAccount(bench.accountId, { limitedUntil: null });
      w.emit({ type: 'account.updated', payload: { account: w.accountView(bench.accountId)! }, projectId: null, at: Date.now() });
    });
    await waitFor('the lost login', () => bench.app.store.read.project(bench.projectId)?.leadWait[0]?.code === 'signed_out');
    expect(bench.app.store.read.account(bench.accountId)?.status).toBe('expired');
  });

  it('starts a new session from a handoff when the conversation is lost', async () => {
    bench = await startBench(
      [hello, { name: 'never', steps: [] }].map((script, i) => (i === 0 ? { ...script, times: 1 } : script)).concat([]),
      { delayScale: 0 },
    );
    // So long that nothing after it would be looked at.
    await bench.say(`Remember the blue door. ${'Paint it. '.repeat(500)}`);
    await ended();
    await bench.browser.call('newLeadSession', { params: { id: bench.projectId } });
    await bench.browser.call('createNote', { body: { projectId: bench.projectId, text: 'Colours come from the palette', pinned: false } });
    await bench.say('What was the colour?');
    await ended(2);
    const request = bench.fakes.claude.turns[1]?.request;
    expect(request?.resumeRef).toBeUndefined();
    expect(request?.prompt).toContain('Remember the blue door');
    expect(request?.prompt).toContain('Hello owner');
    // Chosen by what the owner asks now, not by what was said before.
    expect(request?.prompt).toContain('Colours come from the palette');
    const { sessions } = await bench.browser.call('listSessions', { params: { id: bench.projectId } });
    expect(sessions).toHaveLength(2);
  });
});

describe('approvals', () => {
  const asks: FakeScript = {
    name: 'asks',
    steps: [
      { type: 'text', text: 'May I?' },
      {
        type: 'approval',
        title: 'Run a command',
        detail: { kind: 'command', command: 'npm publish', cwd: null },
        allowed: [{ type: 'text', text: 'Did it' }],
        denied: [{ type: 'text', text: 'Left it' }],
      },
    ],
  };
  const pending = () => waitFor('the request', () => bench.app.store.read.pendingApprovals({})[0]);

  it.each([
    ['allow', 'allowed', 'Did it'],
    ['deny', 'denied', 'Left it'],
  ] as const)('carries %s to the agent, once', async (decision, status, answer) => {
    bench = await startBench([asks]);
    await bench.say('Go');
    const { id } = await pending();
    await bench.browser.call('decideApproval', { params: { id }, body: { decision } });
    await ended();
    expect(bench.events('approval.resolved')).toMatchObject([{ payload: { approvalId: id, status } }]);
    expect((await items()).at(-1)).toMatchObject({ message: { body: answer } });
    expect(await bench.browser.ask('decideApproval', { params: { id }, body: { decision } })).toMatchObject({ status: 409, json: { error: { code: 'expired' } } });
  });

  it('expires with its turn, and the next prompt says so', async () => {
    bench = await startBench([{ ...asks, times: 1 }, hello]);
    await bench.say('Go');
    const { id } = await pending();
    await bench.say('Never mind', 'interrupt');
    await ended(2);
    expect(bench.app.store.read.approval(id)?.status).toBe('expired');
    expect(bench.fakes.claude.turns[1]?.request.prompt).toContain('> - Run a command');
  });
});

describe('waking', () => {
  it('collects messages from others for a moment, but not those of the owner', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    const create = (createdAt: number) =>
      bench.app.store.tx(w => {
        const { message } = w.createMessage({
          id: crypto.randomUUID(), idempotencyKey: newKey(), projectId: bench.projectId, taskId: null, sessionId: null,
          sender: 'system', recipient: 'lead', body: 'A gate failed', badge: 'failed', source: null, wakes: true, createdAt,
        });
        const { idempotencyKey: _k, wakes: _w, attempts: _a, ...view } = message;
        w.emit({ type: 'message.created', payload: { message: view }, projectId: bench.projectId, at: createdAt });
      });
    const created = Date.now() - MESSAGE_BATCH_MS + 700;
    create(created);
    await waitFor('the wait', () => bench.app.store.read.project(bench.projectId)?.leadWait[0]?.code === 'batching');
    const [started] = await waitFor('the turn', () => bench.events('turn.started').length > 0 && bench.events('turn.started'));
    expect(started?.at).toBeGreaterThanOrEqual(created + MESSAGE_BATCH_MS);
    expect(started?.at).toBeLessThan(created + MESSAGE_BATCH_MS + 1500);
    expect(bench.app.store.read.project(bench.projectId)?.leadWait).toEqual([]);
  });

  it('says why nothing happens without an account', async () => {
    bench = await startBench([hello]);
    await bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: LEAD_ROLE },
      body: { title: 'Manager', access: 'read', instructions: '', bindings: [] },
    });
    await bench.say('Anyone?');
    await waitFor('the reason', () => bench.app.store.read.project(bench.projectId)?.leadWait[0]?.code === 'no_binding');
  });

  it('starts a new session when the instructions change', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    await bench.say('One');
    await ended();
    const before = bench.sessionId();
    await bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: LEAD_ROLE },
      body: { title: 'Manager', access: 'read', instructions: 'Answer in Danish.', bindings: [{ accountId: bench.accountId, rank: 0, model: 'big' }] },
    });
    await bench.say('Two');
    await ended(2);
    expect(bench.sessionId()).not.toBe(before);
    expect(bench.fakes.claude.turns[1]?.request).toMatchObject({ model: 'big', instructions: expect.stringContaining('Answer in Danish.') });
    // Only a new conversation gets the board. Said again, it would only cost.
    await bench.say('Three');
    await ended(3);
    const roles = /The board as it is now\.[^\n]*\n> \{.*"name":"developer","title":"Developer"/;
    expect(bench.fakes.claude.turns.map(({ request }) => roles.test(request.prompt))).toEqual([true, true, false]);
    expect(bench.fakes.claude.turns[2]?.request.prompt).not.toMatch(/board/);
  });

  it('leaves the model of a Manager on Auto to the provider', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    await bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: LEAD_ROLE },
      body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId: bench.accountId, rank: 0, model: AUTO_MODEL }] },
    });
    await bench.say('One');
    await ended();
    expect(bench.fakes.claude.turns[0]?.request.model).toBeUndefined();
  });

  it('moves to the account that the owner puts first, and keeps its session when only a fallback changes', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    bench.app.store.tx(w => {
      w.createAccount({ id: 'acc-codex', alias: 'Codex', provider: 'codex', auth: 'subscription', homeDir: path.join(bench.dir, 'other'), sandbox: 'ready', createdAt: Date.now() });
      w.updateAccount('acc-codex', { status: 'ready', identity: 'b@example.com' });
    });
    const assign = (...ids: string[]) =>
      bench.browser.call('saveRole', {
        params: { id: bench.projectId, name: LEAD_ROLE },
        body: { title: 'Manager', access: 'read', instructions: '', bindings: ids.map((accountId, rank) => ({ accountId, rank, model: null })) },
      });
    await bench.say('One');
    await ended();
    const before = bench.sessionId();
    await assign(bench.accountId, 'acc-codex');
    await bench.say('Two');
    await ended(2);
    expect(bench.sessionId()).toBe(before);
    await assign('acc-codex', bench.accountId);
    await bench.say('Three');
    await ended(3);
    expect(bench.fakes.codex.turns).toHaveLength(1);
    expect(bench.fakes.codex.turns[0]?.request.prompt).toContain('Three');
  });
});

it('gives an agent a token that works only while its turn runs, and offers the tools of its role', async () => {
  bench = await startBench([hang]);
  let access = { url: '', token: '' };
  const run = bench.fakes.claude.run;
  bench.fakes.claude.run = (request, approve) => {
    access = request.mcp!;
    return run(request, approve);
  };
  await bench.say('Go');
  await waitFor('the turn', () => bench.events('turn.text').length > 0);
  const list = () =>
    send(bench.app.port, {
      method: 'POST',
      path: '/mcp',
      host: `127.0.0.1:${bench.app.port}`,
      headers: { accept: 'application/json, text/event-stream', authorization: `Bearer ${access.token}` },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
  expect(access.url).toBe(`http://127.0.0.1:${bench.app.port}/mcp`);
  const { status, json } = await list();
  const offered = (json as { result: { tools: { name: string }[] } }).result.tools.map(({ name }) => name);
  expect([status, offered.includes('create_task'), offered.includes('submit_result'), offered.includes('search_project')]).toEqual([200, true, false, true]);
  // It opens nothing else.
  expect((await send(bench.app.port, { path: '/api/projects', cookie: access.token })).status).toBe(401);
  await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } });
  await ended();
  expect((await list()).status).toBe(401);
  expect(JSON.stringify(bench.events())).not.toContain(access.token);
});

it('runs the demo scripts of chat mode', async () => {
  bench = await startBench(chattyDemo(), { delayScale: 0 });
  await bench.say('Hi');
  await ended();
  expect((await items()).filter(item => item.kind === 'tool')).toHaveLength(3);
});
