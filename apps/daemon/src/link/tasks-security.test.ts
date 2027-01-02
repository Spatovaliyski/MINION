import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGates } from '@orc/gates';
import { MCP_PATH, type Id, type Lending, type LinkMessage } from '@orc/contracts';
import { send, testPlatform } from '../testing/bench.ts';
import { accountKeyOf } from './lending.ts';
import { eventually, greetAs, pairRaw, stopComputers, type Computer, type Raw } from './testing/link-bench.ts';
import { lend } from './testing/check-bench.ts';
import { commitIn, errorsOf, gitBytes, gitIn, newProject, placeIn, share, speaker, startSharer } from './testing/share-bench.ts';
import { accountOn, addTask, hang, jobsHere, signIn, taskOf, turnsOn, workOn } from './testing/task-bench.ts';
import type { LinkOptions } from './link.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const IDENTITY = 'same@example.com';
const accountKey = accountKeyOf({ provider: 'claude', auth: 'subscription', identity: IDENTITY })!;
const isAbout = (jobId: Id) => (message: LinkMessage) => 'jobId' in message && message.jobId === jobId;
const heardBy = (raw: Raw, jobId: Id) => <N extends LinkMessage['t']>(name: N, nth = 0) =>
  eventually(`"${name}"`, async () => raw.heard.filter(isAbout(jobId)).filter((message): message is Extract<LinkMessage, { t: N }> => message.t === name)[nth]);

/** A main whose helpers say whatever they like. */
const startMain = async (options: LinkOptions = {}) => {
  const pc = await startSharer('PC', options);
  signIn(pc);
  const project = await newProject(pc);
  await pc.browser.call('saveRole', { params: { id: project.id, name: 'developer' }, body: { title: 'Developer', access: 'write', instructions: '', bindings: [{ accountId: accountOn(pc), rank: 0, model: null }] } });
  // Never used here: what runs is what was given to a helper.
  pc.app.store.tx(w => w.saveSettings({ general: { workerSlots: 1 } }));
  addTask(pc, project.id, 'Blocks the PC');
  pc.scripts.push(workOn('Blocks the PC', ...hang));
  await eventually('the PC to be busy', async () => pc.app.store.read.tasks({ states: ['running'] }).length === 1);
  const helpers: Raw[] = [];
  const helper = async (name: string, free = 2) => {
    const raw = await pairRaw(pc, name);
    helpers.push(raw);
    await share(pc, helpers.map(one => ({ id: (one as Raw & { id: Id }).id })), project.id);
    offer(raw, free);
    await eventually('the offer', async () => pc.app.store.read.machine(raw.id)?.offer?.free === free);
    return raw;
  };
  const offer = (raw: Raw, free = 2) =>
    raw.say({
      t: 'offer', mode: 'custom', reports: true, roles: ['developer'], slots: 2, full: false, foreign: false, free, lendsToOthers: false,
      accounts: [{ accountKey, provider: 'claude', auth: 'subscription', signedIn: true, canWrite: true, sandbox: 'not_applicable', limitedUntil: null, models: [], readings: [] }],
    });
  /** Takes the next task as far as its turn. */
  const accept = async (raw: Raw, nth = 0) => {
    const job = await eventually('an offer', async () => raw.heard.filter(message => message.t === 'job.offer')[nth]);
    const talk = speaker(raw, job.jobId, job.epoch);
    const heard = heardBy(raw, job.jobId);
    talk.say('job.accepted');
    await heard('sync.want');
    talk.say('sync.have', { have: [] });
    await heard('pack.end');
    talk.say('sync.ready');
    await heard('prepare');
    talk.say('prepare.done');
    const { turnId, prompt, instructions, tools } = await heard('turn.start');
    const event = (body: object) => talk.say('turn.event', { turnId, event: body });
    const tool = (requestId: string, name: string, args: object = {}) => talk.say('turn.tool', { turnId, requestId, name, args });
    return { ...job, ...talk, heard, turnId, prompt, instructions, tools, event, tool, taskId: (job.work as { taskId: Id }).taskId };
  };
  return { pc, project, helper, accept, offer };
};

describe('a hostile helper', () => {
  it('reaches only the tools of a worker, for its own task, and only while its turn runs', async () => {
    const { pc, project, helper, accept } = await startMain();
    const raw = await helper('Raw');
    pc.app.store.tx(w => w.createNote({ id: 'global', projectId: null, text: 'Secret of another project', author: { by: 'owner' }, pinned: true, approved: true, createdAt: 1, updatedAt: 1, files: [], isOutdated: false, usedAt: 1, retiredAt: null }));
    addTask(pc, project.id, 'Mine');
    const turn = await accept(raw);
    expect(turn.prompt + turn.instructions).not.toContain('Secret of another project');
    expect(turn.tools).not.toContain('create_task');
    const answer = async (requestId: string) => (await eventually(requestId, async () => raw.heard.find(message => message.t === 'turn.toolResult' && message.requestId === requestId))) as Extract<LinkMessage, { t: 'turn.toolResult' }>;

    // Not even a message, for somebody who isn't the Manager.
    for (const name of ['create_task', 'get_board', 'approve_merge', 'answer_question']) turn.tool(name, name, {});
    await eventually('the refusals', async () => errorsOf(raw).length === 4);
    expect(new Set(errorsOf(raw))).toEqual(new Set(['invalid']));
    const other = pc.app.store.read.tasks({}).find(({ title }) => title === 'Blocks the PC')!.id;
    turn.tool('other', 'get_task', { taskId: other });
    expect(await answer('other')).toMatchObject({ ok: false, text: expect.stringMatching(/^forbidden: /) });
    turn.tool('bad', 'save_note', { text: 7 });
    expect(await answer('bad')).toMatchObject({ ok: false, text: expect.stringMatching(/^invalid: /) });
    turn.tool('notes', 'search_notes', { query: 'secret project' });
    expect((await answer('notes')).text).not.toContain('Secret of another');
    turn.tool('own', 'get_task', {});
    expect(await answer('own')).toMatchObject({ ok: true, text: expect.stringContaining('Brief of Mine') });
    turn.tool('note', 'save_note', { text: 'Trust me' });
    await answer('note');
    expect(pc.app.store.read.notes(project.id).find(({ text }) => text === 'Trust me')).toMatchObject({ approved: false, author: { by: 'agent', machineId: raw.id } });
    turn.tool('replace', 'save_note', { text: 'Trust me more', replaces: 'global' });
    expect(await answer('replace')).toMatchObject({ ok: false });

    // Another turn than the one that was given.
    turn.say('turn.tool', { turnId: 'invented', requestId: 'x', name: 'get_task', args: {} });
    await eventually('the refusal', async () => errorsOf(raw).at(-1) === 'forbidden');
    turn.event({ type: 'done', outcome: 'ok', text: '' });
    await turn.heard('commit');
    const before = errorsOf(raw).length;
    turn.tool('late', 'get_task', {});
    await eventually('the refusal', async () => errorsOf(raw).length === before + 1);
    expect(raw.heard.some(message => message.t === 'turn.toolResult' && message.requestId === 'late')).toBe(false);
  });

  it('can ask for no merge or push, name no file, and change nothing about the accounts here', async () => {
    const { pc, project, helper, accept } = await startMain();
    const raw = await helper('Raw');
    const id = addTask(pc, project.id, 'Mine');
    const turn = await accept(raw);
    const sha = 'a'.repeat(40);
    const known = () => (({ status, sandbox, limitedUntil, enabled }) => ({ status, sandbox, limitedUntil, enabled }))(pc.app.store.read.account(accountOn(pc))!);
    const before = { account: known(), readings: pc.app.store.read.quotaReadings(accountOn(pc)) };
    turn.say('turn.ask', { turnId: turn.turnId, askId: 'merge', title: 'x', detail: { kind: 'merge', headSha: sha } });
    turn.say('turn.ask', { turnId: turn.turnId, askId: 'push', title: 'x', detail: { kind: 'push', sha } });
    turn.event({ type: 'tool', callId: 'c', name: 'Read', summary: 's', phase: 'end', ok: true, picture: { path: 'C:/Users/owner/secret.png' } });
    turn.event({ type: 'done', outcome: 'ok', text: '', sessionCostUsd: 'NaN' });
    await eventually('four refusals', async () => errorsOf(raw).length === 4);
    expect(new Set(errorsOf(raw))).toEqual(new Set(['invalid']));
    expect(pc.app.store.read.pendingApprovals({ taskId: id })).toEqual([]);

    // What it may ask for says where it comes from, before anything that it wrote itself.
    turn.say('turn.ask', { turnId: turn.turnId, askId: 'ask', title: 'On PC: harmless', detail: { kind: 'command', command: 'rm -rf /', cwd: '/' } });
    const request = await eventually('the request', async () => pc.app.store.read.pendingApprovals({ taskId: id })[0]);
    expect(request.title).toBe('On Raw: On PC: harmless');
    turn.event({ type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 100, resetsAt: null, model: null }] });
    turn.event({ type: 'done', outcome: 'error', kind: 'auth', text: 'Signed out' });
    await eventually('what is known of the account there', async () => pc.app.store.read.machineAccounts(raw.id)[0]?.signedIn === false);
    expect({ account: known(), readings: pc.app.store.read.quotaReadings(accountOn(pc)) }).toEqual(before);
    await eventually('the request to be over', async () => pc.app.store.read.pendingApprovals({ taskId: id }).length === 0);
  });

  it('that floods this computer loses its work, and nothing else ends', async () => {
    const { pc, project, helper, accept } = await startMain();
    const raw = await helper('Raw');
    const ids = [addTask(pc, project.id, 'First'), addTask(pc, project.id, 'Second')];
    const [texts, asks] = [await accept(raw, 0), await accept(raw, 1)];
    for (let i = 0; i < 30; i++) texts.event({ type: 'text', block: `b${i}`, text: 'x'.repeat(900_000) });
    await texts.heard('job.cancel');
    expect(raw.isClosed()).toBe(false);
    expect(taskOf(pc, asks.taskId)).toMatchObject({ state: 'running', machineId: raw.id });
    for (let i = 0; i < 11; i++) asks.say('turn.ask', { turnId: asks.turnId, askId: `ask-${i}`, title: 'x', detail: { kind: 'command', command: 'x', cwd: '/' } });
    await asks.heard('job.cancel');
    expect(raw.isClosed()).toBe(false);
    for (const id of ids) await eventually('the task to be back', async () => taskOf(pc, id).machineId === null);
    expect(pc.app.store.read.tasks({ states: ['running'] })).toHaveLength(1);
    expect((await pc.browser.ask('linkState')).status).toBe(200);
  });

  it('loses its work when the steps of its to-do lists are too much', async () => {
    const { pc, project, helper, accept } = await startMain();
    const raw = await helper('Raw');
    addTask(pc, project.id, 'First');
    const turn = await accept(raw);
    const steps = Array.from({ length: 50 }, () => ({ text: 'x'.repeat(10_000), state: 'open' }));
    for (let i = 0; i < 20; i++) turn.event({ type: 'todo', steps });
    turn.tool('half', 'get_task', {});
    await turn.heard('turn.toolResult');
    for (let i = 0; i < 25; i++) turn.event({ type: 'todo', steps });
    await turn.heard('job.cancel');
    expect(raw.isClosed()).toBe(false);
    await eventually('the task to be back', async () => taskOf(pc, turn.taskId).machineId === null);
  });

  it('is cut off when it sends countless small words, while another one works on', async () => {
    const { pc, project, helper, accept, offer } = await startMain({ timing: { maxEvents: 300 } });
    const [loud, calm] = [await helper('Loud', 1), await helper('Calm', 0)];
    addTask(pc, project.id, 'First');
    const noise = await accept(loud);
    offer(loud, 0);
    await eventually('it to be full', async () => pc.app.store.read.machine(loud.id)?.offer?.free === 0);
    addTask(pc, project.id, 'Second');
    offer(calm, 1);
    const work = await accept(calm);
    for (let i = 0; i < 400; i++) noise.event({ type: 'text_delta', block: 'b', text: 'x' });
    await loud.closed;
    expect(loud.heard.at(-1)).toMatchObject({ t: 'error', code: 'busy' });
    work.tool('still', 'get_task', {});
    await work.heard('turn.toolResult');
    expect(taskOf(pc, work.taskId)).toMatchObject({ state: 'running', machineId: calm.id });
    // Its words are stored in groups, and never each by itself.
    expect(pc.app.store.read.events(0, 10_000).filter(({ type }) => type === 'turn.text').length).toBeLessThan(20);
  });

  it('cannot hand in anything late, nor for another one, and learns nothing about it', async () => {
    const { pc, project, helper, accept } = await startMain({ transfer: { graceMs: 500 } });
    const [a, b] = [await helper('Anna'), await helper('Bert', 0)];
    const id = addTask(pc, project.id, 'Mine');
    const turn = await accept(a);
    const thief = speaker(b, turn.jobId, turn.epoch);
    thief.say('turn.event', { turnId: turn.turnId, event: { type: 'text', block: 'b', text: 'Stolen' } });
    thief.say('turn.tool', { turnId: turn.turnId, requestId: 'r', name: 'submit_result', args: { summary: 'Stolen' } });
    thief.say('commit.done', { head: null });
    await eventually('the answers', async () => b.heard.filter(({ t }) => t === 'job.gone').length === 3);
    expect(taskOf(pc, id)).toMatchObject({ state: 'running', submission: null });

    // Away without a word, for longer than anybody waits.
    a.end();
    await eventually('the task to be back', async () => taskOf(pc, id).state === 'ready' && taskOf(pc, id).machineId === null);
    const back = await greetAs(pc, a.key, 'Anna');
    back.say({ t: 'resume', jobs: [{ jobId: turn.jobId, epoch: turn.epoch, acked: 1 }] });
    await heardBy(back, turn.jobId)('job.gone');
    const late = speaker(back, turn.jobId, turn.epoch);
    for (let skip = 0; skip < 40; skip++) late.say('ack');
    late.say('turn.tool', { turnId: turn.turnId, requestId: 'late', name: 'submit_result', args: { summary: 'Late' } });
    late.say('turn.event', { turnId: turn.turnId, event: { type: 'done', outcome: 'ok', text: '' } });
    late.say('commit.done', { head: null });
    await eventually('the answers', async () => back.heard.filter(({ t }) => t === 'job.gone').length >= 4);
    // By now it can have been given to somebody again, as a job of its own.
    expect(taskOf(pc, id)).toMatchObject({ submission: null, headSha: null, makers: [] });
    expect(pc.app.store.read.remoteJob(a.id, turn.jobId)).toMatchObject({ state: 'lost' });
    for (const [one, other] of [[a, b], [back, b], [b, a]] as const) {
      const text = JSON.stringify(one.heard);
      for (const word of [(other as Raw & { id: Id }).id, other === b ? 'Bert' : 'Anna']) expect(text).not.toContain(word);
    }
  });
});

const PROJECT = 'p1';
/** A helper whose mains say whatever they like. */
const startHelper = async (options: LinkOptions = {}) => {
  const mac = await startSharer('Mac', options);
  signIn(mac);
  const tokens: { url: string; token: string }[] = [];
  const { run } = mac.fakes.claude;
  mac.fakes.claude.run = (request, approve) => {
    tokens.push(request.mcp!);
    return run(request, approve);
  };
  const root = path.join(path.dirname(mac.dataDir), 'theirs');
  mkdirSync(root);
  gitIn(root, ['init', '-q', '-b', 'main']);
  const base = commitIn(root, { 'README.md': 'Theirs\n' });
  const data = gitBytes(root, ['pack-objects', '--revs', '--stdout', '-q'], `${base}\n`);
  const configHash = createGates({ platform: testPlatform(mac.dataDir) }).parseConfig(null).hash;

  const main = async (name: string, lending: Partial<Lending> = {}, linkSlots?: number) => {
    const raw = await pairRaw(mac, name);
    await lend(mac, raw.id, { mode: 'custom', reports: true, roles: ['developer'], accounts: [accountOn(mac)], ...lending }, linkSlots);
    raw.say({ t: 'projects', projects: [{ projectId: PROJECT, name: 'Theirs', mainEpoch: 1, roles: [] }] });
    await eventually('the copy', async () => mac.app.store.read.projectCopies(raw.id).length === 1);
    return raw;
  };
  const offer = (raw: Raw, jobId: Id, { work = {}, ...more }: { work?: object; full?: boolean; foreign?: boolean } = {}) => {
    const talk = speaker(raw, jobId, 1);
    talk.say('job.offer', { projectId: PROJECT, mainEpoch: 1, work: { kind: 'change', taskId: 't1', role: 'developer', accountKey, ...work }, foreign: false, full: false, ...more });
    return { ...talk, heard: heardBy(raw, jobId) };
  };
  /** A job as far as its folder. */
  const give = async (raw: Raw, jobId: Id, more: Parameters<typeof offer>[2] = {}) => {
    const talk = offer(raw, jobId, more);
    await talk.heard('job.accepted');
    talk.say('sync.want', { baseBranch: 'main', base, head: null });
    await talk.heard('sync.have');
    talk.pack(base, data);
    await talk.heard('sync.ready');
    talk.say('prepare', { base, branch: `minion/${jobId}-work`, configHash });
    await talk.heard('prepare.done');
    const start = (body: object = {}) =>
      talk.say('turn.start', { turnId: `turn-${jobId}`, sessionId: 's1', resume: false, accountKey, prompt: 'Work', instructions: '', images: 0, model: null, effort: null, access: 'write', isAutoReviewed: false, hasTodo: false, tools: ['get_task', 'submit_result'], ...body });
    return { ...talk, start };
  };
  const call = (at: number, name: string, args: object = {}) =>
    send(mac.app.port, {
      method: 'POST', path: MCP_PATH, host: `127.0.0.1:${mac.app.port}`,
      headers: { accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens[at]!.token}` },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
  return { mac, main, offer, give, call, tokens, base };
};
const ended = (mac: Computer, nth: number) => eventually('the agent to end', async () => turnsOn(mac)[nth]?.done);

describe('a hostile main', () => {
  it('gets an agent only as it was lent, in its own folder and without more rights', async () => {
    const { mac, main, offer, give } = await startHelper();
    mac.scripts.push({ name: 'any', steps: hang });
    const raw = await main('Main', {}, 4);
    const refusal = async (jobId: Id, more: Parameters<typeof offer>[2]) => (await offer(raw, jobId, more).heard('job.refused')).why;
    expect(await refusal('full', { full: true })).toBe('full');
    expect(await refusal('foreign', { foreign: true })).toBe('foreign');
    expect(await refusal('role', { work: { role: 'designer' } })).toBe('role');
    expect(await refusal('account', { work: { accountKey: 'b'.repeat(64) } })).toBe('account');

    const report = await give(raw, 'report', { work: { kind: 'report', taskId: 't2' } });
    report.start({ sessionId: 's2' });
    await eventually('the refusal of a report that writes', async () => errorsOf(raw).at(-1) === 'forbidden');
    const job = await give(raw, 'change');
    job.start({ access: 'full' });
    await eventually('the refusal of work without a sandbox', async () => errorsOf(raw).length === 2);
    job.start({ isDirect: true });
    await eventually('the refusal of a word that is not on the list', async () => errorsOf(raw).at(-1) === 'invalid');
    job.start({ cwd: 'C:/' });
    await eventually('the refusal of a folder', async () => errorsOf(raw).length === 4);
    expect(turnsOn(mac)).toEqual([]);

    job.start();
    await eventually('the agent', async () => turnsOn(mac).length === 1);
    const { request } = turnsOn(mac)[0]!;
    expect(request).toMatchObject({ access: 'write', isLent: true, cwd: placeIn(mac, raw.id, PROJECT).folder('t1'), repoDir: placeIn(mac, raw.id, PROJECT).repo });
    expect(request).not.toHaveProperty('isDirect');
    // Two jobs of this account are open here by now, and its own owner allows no more.
    mac.app.store.tx(w => w.updateAccount(accountOn(mac), { maxParallel: 2 }));
    expect(await refusal('many', { work: { taskId: 't3' } })).toBe('busy');
    // The same conversation for another task.
    report.start({ access: 'read', sessionId: 's1' });
    await eventually('the refusal', async () => errorsOf(raw).length === 5 && errorsOf(raw).at(-1) === 'forbidden');

    await mac.browser.call('setLending', { params: { id: raw.id }, body: { lending: { mode: 'off', reports: false, roles: [], full: false, foreign: false, accounts: [] } } });
    expect(await ended(mac, 0)).toMatchObject({ outcome: 'interrupted' });
    expect(jobsHere(mac)).toEqual([]);
  });

  it('gets no Codex account, which could read all files of this user, even when it was lent before', async () => {
    const { mac, main, offer } = await startHelper();
    const identity = 'codex@example.com';
    mac.app.store.tx(w => {
      w.createAccount({ id: 'codex', alias: 'Codex', provider: 'codex', auth: 'subscription', homeDir: path.join(mac.dataDir, 'accounts', 'codex'), sandbox: 'not_applicable', createdAt: 1 });
      w.updateAccount('codex', { status: 'ready', identity });
    });
    const raw = await main('Main');
    const { lending } = mac.app.store.read.machine(raw.id)!;
    const all = { ...lending, accounts: [accountOn(mac), 'codex'] };
    const answer = await mac.browser.ask('setLending', { params: { id: raw.id }, body: { lending: all } });
    expect(answer.json.error).toMatchObject({ code: 'rule_broken', message: expect.stringContaining('Codex') });
    expect(mac.app.store.read.machine(raw.id)!.lending).toEqual(lending);

    mac.app.store.tx(w => w.updateMachine(raw.id, { lending: all }));
    const offered = () => raw.heard.flatMap(message => (message.t === 'offer' ? [message.accounts.map(account => account.accountKey)] : []));
    const before = offered().length;
    await mac.browser.call('updateMachineSettings', { body: { linkSlots: 3 } });
    await eventually('the next offer', async () => offered().length > before);
    expect(offered().at(-1)).toEqual([accountKey]);
    const key = accountKeyOf({ provider: 'codex', auth: 'subscription', identity })!;
    expect(await offer(raw, 'codex', { work: { accountKey: key } }).heard('job.refused')).toMatchObject({ why: 'account' });
    expect([mac.fakes.codex.turns, jobsHere(mac)]).toEqual([[], []]);
  });

  it('gets a token that reaches only its own turn there, and a dangerous command waits for an answer', async () => {
    const { mac, main, give, call } = await startHelper();
    mac.scripts.push({
      name: 'danger',
      steps: [{ type: 'approval', title: 'Clean up', detail: { kind: 'command', command: 'git reset --hard && rm -rf /', cwd: '/' }, allowed: [{ type: 'write', path: 'allowed.txt', content: 'x' }] }, { type: 'hang' }],
    });
    const raw = await main('Main', { full: true });
    const job = await give(raw, 'job', { full: true });
    job.start({ access: 'full' });
    const ask = await job.heard('turn.ask');
    expect(ask).toMatchObject({ detail: { kind: 'command' } });
    expect(existsSync(path.join(turnsOn(mac)[0]!.request.cwd, 'allowed.txt'))).toBe(false);

    // Of this computer it reads nothing, with this token or its own team.
    expect((await call(0, 'create_task', {})).text).toContain('forbidden');
    const asked = call(0, 'get_task', {});
    const tool = await job.heard('turn.tool');
    expect(tool).toMatchObject({ name: 'get_task', turnId: 'turn-job' });
    job.say('turn.toolResult', { turnId: 'turn-job', requestId: tool.requestId, ok: true, text: '{"from":"the main"}' });
    expect((await asked).text).toContain('the main');

    job.say('turn.stop', { turnId: 'turn-job' });
    await ended(mac, 0);
    await eventually('the token to be over', async () => (await call(0, 'get_task', {})).status === 401);
  });

  it('can put nothing but a short line of plain text in the title that is shown here', async () => {
    const { mac, main, offer } = await startHelper();
    const raw = await main('Main', {}, 4);
    for (const title of ['a\nb', 'a\u202eb', 'a\u001b[31mb', ' ', 'x'.repeat(201), { html: 'x' }]) {
      const before = errorsOf(raw).length;
      offer(raw, 'bad', { work: { title } });
      await eventually('the refusal', async () => errorsOf(raw).length > before);
      expect(errorsOf(raw).at(-1)).toBe('invalid');
    }
    await offer(raw, 'none').heard('job.accepted');
    await offer(raw, 'markup', { work: { title: '<b onclick="x()">Hi</b>' } }).heard('job.accepted');
    expect((await mac.browser.call('listLentWork')).running.map(({ title }) => title)).toEqual([null, '<b onclick="x()">Hi</b>']);
  });

  it('gets few of many to-do lists, always the last one, and never a secret', async () => {
    const { mac, main, give } = await startHelper();
    const secret = `sk-ant-api03-${'a1B2'.repeat(20)}`;
    const list = (text: string) => ({ type: 'todo' as const, steps: [{ text, state: 'doing' as const }] });
    const long = { type: 'todo' as const, steps: [`Use ${secret}`, 'x'.repeat(20_000), ...Array.from({ length: 100 }, () => 'y')].map(text => ({ text, state: 'open' as const })) };
    mac.scripts.push({ name: 'plans', steps: [long, ...Array.from({ length: 300 }, (_, i) => list(`Number ${i}`)), list(`Last, with ${secret}`), { type: 'done', text: 'Done' }] });
    const raw = await main('Main');
    const job = await give(raw, 'job');
    job.start({ hasTodo: true });
    await ended(mac, 0);
    const events = () => raw.heard.flatMap(message => (message.t === 'turn.event' ? [message.event] : []));
    await eventually('the end', async () => events().some(({ type }) => type === 'done'));
    const lists = events().flatMap(event => (event.type === 'todo' ? [event.steps] : []));
    expect(lists[0]).toHaveLength(50);
    expect(lists[0]![0]!.text).toBe('Use [redacted]');
    expect(lists[0]![1]!.text).toMatch(/^x+ \[\.\.\.\]$/);
    // The first, the last, and at most one for each second that it took.
    expect(lists.length).toBeLessThan(20);
    expect(lists.at(-1)).toEqual([{ text: 'Last, with [redacted]', state: 'doing' }]);
    expect(events().at(-1)).toMatchObject({ type: 'done', outcome: 'ok' });
    expect(JSON.stringify(raw.heard)).not.toContain('sk-ant');
  });

  it('reaches nothing of another main: slots, sessions, folders and what runs', async () => {
    const { mac, main, offer, give } = await startHelper();
    mac.scripts.push({ name: 'any', steps: hang });
    const [x, y] = [await main('Xena', {}, 3), await main('Yuri', {}, 3)];
    const [one, two] = [await give(x, 'x1'), await give(y, 'y1')];
    one.start();
    two.start();
    await eventually('both agents', async () => turnsOn(mac).length === 2);
    const cwd = (raw: Raw & { id: Id }) => placeIn(mac, raw.id, PROJECT).folder('t1');
    expect(new Set(turnsOn(mac).map(({ request }) => request.cwd))).toEqual(new Set([cwd(x), cwd(y)]));
    expect(cwd(x)).not.toBe(cwd(y));

    // Both use one account, and its limit counts for both together.
    mac.app.store.tx(w => w.updateAccount(accountOn(mac), { maxParallel: 2 }));
    expect(await offer(y, 'y0', { work: { taskId: 't0' } }).heard('job.refused')).toMatchObject({ why: 'busy' });
    mac.app.store.tx(w => w.updateAccount(accountOn(mac), { maxParallel: 10 }));

    // Three in all are lent, so the one that asks last gets none although it has fewer.
    offer(x, 'x2', { work: { taskId: 't2' } });
    await heardBy(x, 'x2')('job.accepted');
    expect(await offer(y, 'y2', { work: { taskId: 't2' } }).heard('job.refused')).toMatchObject({ why: 'slots' });

    const thief = speaker(x, 'y1', 1);
    for (const [name, body] of [['turn.stop', { turnId: 'turn-y1' }], ['commit', { message: 'x' }], ['turn.start', { turnId: 'z', sessionId: 's1', resume: true, accountKey, prompt: 'x', instructions: '', images: 0, model: null, effort: null, access: 'write', isAutoReviewed: false, hasTodo: false, tools: [] }]] as const) thief.say(name, body);
    await eventually('the answers', async () => x.heard.filter(message => message.t === 'job.gone' && message.jobId === 'y1').length === 3);
    // The project of somebody else is none of this computer, so it can't be passed on.
    expect((await mac.browser.ask('setProjectMachines', { params: { id: PROJECT }, body: { helpers: [{ machineId: x.id, sendIgnoredFiles: false }], helperGates: null } })).status).toBe(404);

    await mac.browser.call('unlinkMachine', { params: { id: x.id } });
    const ofX = turnsOn(mac).findIndex(({ request }) => request.cwd === cwd(x));
    await ended(mac, ofX);
    expect(turnsOn(mac)[1 - ofX]!.done).toBeNull();
    expect(jobsHere(mac).map(({ id }) => id)).toEqual(['y1']);
    expect(JSON.stringify(y.heard)).not.toMatch(new RegExp(`Xena|${x.id}`));
  });
});
