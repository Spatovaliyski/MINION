import { copyFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIRECT_ROLE, LEAD_QUIET_MS, LEAD_ROLE, roleAddress, type Id } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { newKey } from './testing/bench.ts';
import { CLAUDE, CODEX, idle, say, startTeam, submit, worker, type TeamBench, type TeamOptions } from './testing/team-bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});
const start = async (scripts: FakeScript[], options?: TeamOptions) => (bench = await startTeam(scripts, options));

/** Whoever has a chat: the Manager, a role that is asked, or the agent alone. */
const chatty = (...steps: FakeStep[]): FakeScript => ({ name: 'chat', steps });
const project = () => ({ params: { id: bench.projectId } });
const letter = (role: string, body: string, goOn?: { sessionId: Id; as: 'same' | 'summary' }, idempotencyKey = newKey()) => ({
  ...project(),
  body: { idempotencyKey, to: roleAddress(role), body, mode: 'queue' as const, ...(goOn && { goOn }) },
});
const write = (role: string, body: string) => bench.browser.call('sendMessage', letter(role, body));
const goOn = (role: string, sessionId: Id, body: string, as: 'same' | 'summary' = 'same') => bench.browser.ask('sendMessage', letter(role, body, { sessionId, as }));
const open = (role: string) => bench.app.store.read.openRoleSession(bench.projectId, role);
const session = (id: Id) => bench.app.store.read.session(id)!;
const requests = () => [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].map(turn => turn.request);
const endedTurns = (count: number) => bench.until(`${count} ended turns`, () => bench.events('turn.ended').length >= count);
const continuation = (sessionId: Id) => bench.browser.call('continuation', { params: { id: bench.projectId, sessionId } });
const startAnew = (role: string) =>
  role === LEAD_ROLE ? bench.browser.call('newLeadSession', project()) : bench.browser.call('newRoleSession', { params: { id: bench.projectId, name: role } });
const bodies = async (sessionId: Id) =>
  (await bench.browser.call('timeline', { params: { id: sessionId } })).items.flatMap(item => (item.kind === 'message' && item.message.sender === 'owner' ? [item.message.body] : []));
const openChats = (role: string) =>
  [false, true].flatMap(archived => bench.app.store.read.sessionViews({ projectId: bench.projectId, archived })).filter(row => row.role === role && row.taskId === null && row.endedAt === null);
/** An ended chat about a door, and an open one about a window. */
const twoChats = async (role: string): Promise<{ door: Id; window: Id }> => {
  if (role === DIRECT_ROLE) await bench.browser.call('updateProject', { ...project(), body: { mode: 'direct' } });
  const before = bench.events('turn.ended').length;
  await write(role, 'Remember the door');
  await endedTurns(before + 1);
  const door = open(role)!.id;
  await startAnew(role);
  await write(role, 'Remember the window');
  await endedTurns(before + 2);
  return { door, window: open(role)!.id };
};

describe('clearing the past sessions', () => {
  it('archives all that have ended and no open one, deletes nothing, and each can be restored', async () => {
    await start([chatty(say('Noted'))]);
    const { door, window } = await twoChats(LEAD_ROLE);
    const { door: old, window: asked } = await twoChats('backend');
    const list = async (archived: boolean) => (await bench.browser.call('listSessions', { ...project(), query: { archived } })).sessions.map(({ id }) => id).toSorted();

    await bench.browser.call('archiveEndedSessions', project());

    expect(await list(true)).toEqual([door, old].toSorted());
    expect(await list(false)).toEqual([window, asked].toSorted());
    expect(session(window).endedAt).toBeNull();
    expect(await bodies(door)).toEqual(['Remember the door']);
    const told = bench.events('session.updated').length;
    await bench.browser.call('archiveEndedSessions', project());
    expect(bench.events('session.updated')).toHaveLength(told);

    await bench.browser.call('updateSession', { params: { id: door }, body: { archived: false } });
    expect(await list(true)).toEqual([old]);
  });
});

describe('going on with an ended chat', () => {
  it.each([LEAD_ROLE, 'backend', DIRECT_ROLE])('resumes the conversation of %s itself, and the other one can be resumed after it', async role => {
    await start([chatty(say('Noted'))]);
    const { door, window } = await twoChats(role);
    expect(await continuation(door)).toEqual({ problem: null, canSummarize: true, isBusy: false });

    expect((await goOn(role, door, 'And its colour?')).status).toBe(200);
    await endedTurns(3);
    expect(openChats(role).map(({ id }) => id)).toEqual([door]);
    expect(session(window).endedAt).not.toBeNull();
    const back = requests().at(-1)!;
    expect(back.resumeRef).toBe(session(door).providerRef);
    expect(back.resumeRef).not.toBe(session(window).providerRef);
    expect(back.prompt).toMatch(/went back to an earlier chat[\s\S]*And its colour\?/);
    expect(await bodies(door)).toEqual(['Remember the door', 'And its colour?']);

    // The one that made room for it, in the same way. What it is told is said once.
    await goOn(role, window, 'And its size?');
    await endedTurns(4);
    expect(openChats(role).map(({ id }) => id)).toEqual([window]);
    expect(requests().at(-1)!.resumeRef).toBe(session(window).providerRef);
    await write(role, 'Thanks');
    await endedTurns(5);
    expect(requests().at(-1)!.prompt).not.toContain('went back');
    expect(await bodies(window)).toEqual(['Remember the window', 'And its size?', 'Thanks']);
  });

  it('gives the Manager the board of now, what the newer chat left, and the instructions of now', async () => {
    await start([worker(...idle), chatty(say('Noted'))]);
    const { door } = await twoChats(LEAD_ROLE);
    await bench.addTask({ title: 'Paint the fence' });
    await bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: LEAD_ROLE },
      body: { title: 'Manager', access: 'read', instructions: 'Answer in Danish.', bindings: [{ accountId: CLAUDE, rank: 0, model: null }] },
    });
    // Its rules changed, so that chat ended too.
    expect(open(LEAD_ROLE)).toBeNull();
    await goOn(LEAD_ROLE, door, 'Where are we?');
    await bench.until('the answer', () => bench.fakes.claude.turns.length === 3 && !bench.app.store.read.runningTurn(door));
    const { prompt, instructions, resumeRef } = bench.fakes.claude.turns.at(-1)!.request;
    expect(resumeRef).toBe(session(door).providerRef);
    expect(instructions).toContain('Answer in Danish.');
    expect(prompt).toMatch(/The board as it is now\.[\s\S]*Paint the fence/);
    expect(prompt).toContain('Remember the window');
    expect(prompt).not.toContain('Remember the door');
  });

  it('takes an archived one back, and does it once for a repeated message', async () => {
    await start([chatty(say('Noted'))]);
    const { door, window } = await twoChats('backend');
    await bench.browser.call('updateSession', { params: { id: door }, body: { archived: true } });
    const again = letter('backend', 'Go on', { sessionId: door, as: 'same' });
    const first = await bench.browser.call('sendMessage', again);
    await endedTurns(3);
    expect(session(door)).toMatchObject({ endedAt: null, archivedAt: null });
    await goOn('backend', window, 'Back here');
    await endedTurns(4);
    expect((await bench.browser.call('sendMessage', again)).id).toBe(first.id);
    expect(openChats('backend').map(({ id }) => id)).toEqual([window]);
  });

  it('is refused while the open chat works, and for a chat that is not of this project, role or kind', async () => {
    await start([{ ...chatty(say('Noted')), times: 2 }, worker(submit()), chatty(...idle)]);
    const { door, window } = await twoChats('backend');
    const task = await bench.addTask();
    const ofTask = (await bench.until('its session', () => bench.app.store.read.openTaskSession(task))).id;
    await write('backend', 'Think long');
    await bench.until('the turn', () => bench.app.store.read.runningTurn(window));

    expect(await continuation(door)).toMatchObject({ problem: null, isBusy: true });
    const seq = bench.events('message.created').length;
    expect((await goOn('backend', door, 'Hello')).json.error.code).toBe('busy');
    expect((await goOn(LEAD_ROLE, door, 'Hello')).json.error.code).toBe('invalid');
    expect((await goOn('backend', ofTask, 'Hello')).json.error).toMatchObject({ code: 'conflict', details: { problem: 'task' } });

    const other = await bench.addProject('second');
    const elsewhere = { ...letter('backend', 'Hello', { sessionId: door, as: 'same' }), params: { id: other.projectId } };
    expect((await bench.browser.ask('sendMessage', elsewhere)).json.error.code).toBe('not_found');
    expect((await bench.browser.ask('continuation', { params: { id: other.projectId, sessionId: door } })).status).toBe(404);
    expect(bench.events('message.created').length).toBe(seq);
    expect(openChats('backend').map(({ id }) => id)).toEqual([window]);
  });

  it('takes along what waits for the role, and delivers it once', async () => {
    await start([{ ...chatty(say('Noted')), times: 2 }, { ...chatty(...idle), times: 1 }, chatty(say('Read'))]);
    const { door, window } = await twoChats('backend');
    await write('backend', 'Unread');
    await bench.until('the turn', () => bench.events('turn.text').length >= 3);
    await bench.browser.call('interruptSession', { params: { id: window } });
    await endedTurns(3);

    await goOn('backend', door, 'Read this too');
    await endedTurns(4);
    const { prompt } = requests().at(-1)!;
    // The app's note quotes what was said in the other chat, one level deeper.
    for (const text of ['\n> Unread', '\n> Read this too', 'last used on']) expect(prompt.split(text)).toHaveLength(2);
    expect(bench.app.store.read.pendingMessages(bench.projectId, 'role:backend')).toEqual([]);
  });
});

describe('after a crash', () => {
  const dbFile = () => path.join(bench.dataDir, 'minion.db');
  /** Starts again from the files as they are at this moment, as after a power cut. */
  const crash = async (after: () => Promise<unknown>) => {
    const parts = ['', '-wal'].filter(part => existsSync(dbFile() + part));
    for (const part of parts) copyFileSync(dbFile() + part, path.join(bench.dir, `copy${part}`));
    const { restart } = bench;
    await bench.app.stop();
    for (const part of ['', '-wal', '-shm']) rmSync(dbFile() + part, { force: true });
    for (const part of parts) copyFileSync(path.join(bench.dir, `copy${part}`), dbFile() + part);
    // Stopping a second time does nothing.
    await restart();
    await after();
  };
  const limit = (until: number | null) =>
    bench.app.store.tx(w => {
      w.updateAccount(CODEX, { limitedUntil: until });
      w.emit({ type: 'account.updated', payload: { account: w.accountView(CODEX)! }, projectId: null, at: Date.now() });
    });

  it('goes on in the same chat when it comes before the turn', async () => {
    await start([chatty(say('Noted'))]);
    const { door } = await twoChats('backend');
    limit(Date.now() + 3_600_000);
    await goOn('backend', door, 'And its colour?');
    await crash(async () => {
      expect(openChats('backend').map(({ id }) => id)).toEqual([door]);
      limit(null);
      await endedTurns(3);
    });
    expect(requests()).toMatchObject([{ resumeRef: session(door).providerRef, prompt: expect.stringContaining('And its colour?') }]);
    expect(await bodies(door)).toEqual(['Remember the door', 'And its colour?']);
  });

  it('gives the message and what was missed again when it comes in the middle of the turn', async () => {
    await start([{ ...chatty(say('Noted')), times: 2 }, chatty(...idle)]);
    const { door } = await twoChats('backend');
    await goOn('backend', door, 'And its colour?');
    await bench.until('the turn', () => bench.events('turn.text').length >= 3);
    await crash(() => bench.until('the next turn', () => requests().length > 0));
    expect(openChats('backend').map(({ id }) => id)).toEqual([door]);
    const { prompt, resumeRef } = requests()[0]!;
    expect(resumeRef).toBe(session(door).providerRef);
    for (const text of ['\n> And its colour?', 'last used on']) expect(prompt.split(text)).toHaveLength(2);
  });
});

describe('a chat that can not go on', () => {
  const lost: FakeScript = { name: 'lost', match: { resume: true }, steps: [{ type: 'error', kind: 'session_lost', text: 'No conversation found' }] };

  it('waits for the owner when the provider no longer has it, then starts a new one with its summary', async () => {
    await start([lost, chatty(say('Noted'))]);
    const { door } = await twoChats('backend');
    await goOn('backend', door, 'And its colour?');
    const reason = () => bench.app.store.read.roleChat(bench.projectId, 'backend').pausedReason;
    await bench.until('the pause', reason);
    expect(reason()).toMatch(/no longer had the conversation, so the earlier chat could not go on\. Your message is kept/);
    expect(open('backend')).toBeNull();
    expect(requests()).toHaveLength(3);
    expect(await continuation(door)).toMatchObject({ problem: 'lost', canSummarize: true });
    expect((await goOn('backend', door, 'Again')).json.error).toMatchObject({ code: 'conflict', details: { problem: 'lost' } });

    await bench.browser.call('resumeRole', { params: { id: bench.projectId, name: 'backend' } });
    await endedTurns(4);
    expect(open('backend')!.id).not.toBe(door);
    expect(requests().at(-1)!.resumeRef).toBeUndefined();
    expect(requests().at(-1)!.prompt).toMatch(/Remember the door[\s\S]*> And its colour\?/);
  });

  it('is not moved to another account without a word', async () => {
    await start([chatty(say('Noted'))], { bindings: { backend: [CODEX, CLAUDE] } });
    const { door } = await twoChats('backend');
    bench.app.store.tx(w => w.updateAccount(CODEX, { limitedUntil: Date.now() + 24 * 3_600_000 }));
    await goOn('backend', door, 'And its colour?');
    const chat = () => bench.app.store.read.roleChat(bench.projectId, 'backend');
    await bench.until('the pause', () => chat().pausedReason);
    expect(chat().pausedReason).toMatch(/Its account "Codex" can not work now/);
    expect(requests()).toHaveLength(2);
  });

  it('says why beforehand, and starts a new one with its summary when the owner asks for that', async () => {
    await start([chatty(say('Noted'))]);
    const { door, window } = await twoChats('backend');
    const problem = async () => (await continuation(door)).problem;
    const { store } = bench.app;
    store.tx(w => w.updateAccount(CODEX, { status: 'expired' }));
    expect(await problem()).toBe('signed_out');
    store.tx(w => w.updateAccount(CODEX, { status: 'ready', enabled: false }));
    expect(await problem()).toBe('account_off');
    store.tx(w => w.updateAccount(CODEX, { enabled: true }));
    const role = store.read.role(bench.projectId, 'backend')!;
    const save = (active: boolean) => bench.browser.call('saveRole', { params: { id: bench.projectId, name: 'backend' }, body: { title: role.title, access: role.access, instructions: role.instructions, active, bindings: role.bindings } });
    await save(false);
    expect(await continuation(door)).toMatchObject({ problem: 'role_off', canSummarize: false });
    await save(true);
    await bench.bind('backend', [[CLAUDE, null]]);
    expect(await continuation(door)).toMatchObject({ problem: 'other_account', canSummarize: true });
    expect((await goOn('backend', door, 'Hello')).json.error.code).toBe('conflict');

    expect((await goOn('backend', door, 'And its colour?', 'summary')).status).toBe(200);
    await endedTurns(3);
    const now = open('backend')!;
    expect([door, window]).not.toContain(now.id);
    expect(now).toMatchObject({ accountId: CLAUDE, title: 'And its colour?' });
    const { prompt, resumeRef } = requests().find(request => request.prompt.includes('And its colour?'))!;
    expect(resumeRef).toBeUndefined();
    expect(prompt).toMatch(/An earlier session worked on this before you[\s\S]*Remember the door/);
    expect(openChats('backend')).toHaveLength(1);

    store.tx(w => w.removeAccount(CODEX, Date.now()));
    expect(await problem()).toBe('account_gone');
  });

  it('stays with a role that was deleted, also when a new one has its name', async () => {
    await start([chatty(say('Noted'))]);
    const { door } = await twoChats('backend');
    await bench.browser.call('deleteRole', { params: { id: bench.projectId, name: 'backend' } });
    expect(await continuation(door)).toMatchObject({ problem: 'role_gone', canSummarize: false });
    await bench.bind('backend', [[CODEX, null]]);
    expect(await continuation(door)).toMatchObject({ problem: 'role_gone', canSummarize: false });
    expect((await goOn('backend', door, 'Hello', 'summary')).json.error.code).toBe('conflict');
  });

  it('goes on after a new chat that nobody wrote to since: the next one starts from the chat that ended last', async () => {
    await start([chatty(say('Noted'))]);
    const { door } = await twoChats('backend');
    await goOn('backend', door, 'The door is blue');
    await endedTurns(3);
    await startAnew('backend');
    await write('backend', 'Which colour?');
    await endedTurns(4);
    expect(requests().at(-1)!.prompt).toContain('The door is blue');
  });
});

describe('a message after a quiet hour', () => {
  const grow = (used: number | null) => bench.app.store.tx(w => w.updateSession(open(LEAD_ROLE)!.id, { context: used === null ? null : { used, window: 200_000 } }));
  const talked = async (): Promise<Id> => {
    await write(LEAD_ROLE, 'Remember the door');
    await endedTurns(1);
    grow(90_000);
    return open(LEAD_ROLE)!.id;
  };
  const isNew = async (before: Id): Promise<boolean> => {
    const ended = bench.events('turn.ended').length;
    await write(LEAD_ROLE, 'And its colour?');
    await endedTurns(ended + 1);
    return open(LEAD_ROLE)!.id !== before;
  };

  it('starts a new chat with the Manager from a summary, and the earlier one can be gone back to', async () => {
    await start([chatty(say('Noted'))]);
    const before = await talked();
    bench.pass(LEAD_QUIET_MS + 1);
    expect(await isNew(before)).toBe(true);
    const request = requests().at(-1)!;
    expect(request.resumeRef).toBeUndefined();
    expect(request.prompt).toMatch(/Remember the door[^]*And its colour\?/);
    expect(openChats(LEAD_ROLE)).toMatchObject([{ title: 'And its colour?' }]);
    // The owner sees why, and the agent isn't told.
    const { items } = await bench.browser.call('timeline', { params: { id: open(LEAD_ROLE)!.id } });
    expect(items.filter(item => item.kind === 'message' && item.message.sender === 'system' && item.message.recipient === 'owner')).toHaveLength(1);
    expect(request.prompt).not.toContain('This is a new chat');
    expect(await continuation(before)).toMatchObject({ problem: null });
  });

  it('goes on in the same chat when it was no hour, when the chat is short, and when something is open', async () => {
    await start([{ ...chatty(say('Noted')), match: { role: 'lead' } }, worker(...idle)]);
    const before = await talked();
    expect(await isNew(before)).toBe(false);
    grow(20_000);
    bench.pass(LEAD_QUIET_MS + 1);
    expect(await isNew(before)).toBe(false);
    grow(90_000);
    await bench.addTask();
    bench.pass(LEAD_QUIET_MS + 1);
    expect(await isNew(before)).toBe(false);
  });

  it('leaves the chats with other roles alone', async () => {
    await start([chatty(say('Noted'))]);
    await write('backend', 'Remember the door');
    await endedTurns(1);
    const before = open('backend')!.id;
    bench.app.store.tx(w => w.updateSession(before, { context: { used: 90_000, window: 200_000 } }));
    bench.pass(LEAD_QUIET_MS + 1);
    await write('backend', 'And its colour?');
    await endedTurns(2);
    expect(open('backend')!.id).toBe(before);
  });
});
