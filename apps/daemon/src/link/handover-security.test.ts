/** A handover with a computer in the wrong hands: what an old main may send, what a new main may hold back, and who may claim a project. */
import { randomUUID, sign } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LEAD_ROLE, type HandoverRelease, type Id, type Sha } from '@orc/contracts';
import { taskBranch } from '@orc/git';
import { waitFor } from '../testing/bench.ts';
import { MAX_STEPS } from './releases.ts';
import { createDigest, type Part } from './staging.ts';
import { confirm, handoverIs, handoverOn, mainOn, PICTURE, placeOn, stagingOn } from './testing/handover-bench.ts';
import { eventually, greetAs, newKey, pairRaw, stolenKey, stopComputers, type Key, type Raw } from './testing/link-bench.ts';
import { commitIn, gitBytes, gitIn, newProject, startSharer, type Sharer } from './testing/share-bench.ts';
import { signIn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

type Linked = Awaited<ReturnType<typeof pairRaw>>;
type Row = Record<string, unknown>;
interface Sent {
  rows: Row[];
  heads: { taskId: Id; sha: Sha }[];
  baseBranch: string;
  base: Sha;
  pack: Buffer;
  files: { part: Part; data: Buffer }[];
}

/** As the real one signs, with any key and for anybody. */
const signed = (key: Key, newPin: string, release: Omit<HandoverRelease, 'signature'>): HandoverRelease => {
  const { handoverId, projectId, epoch, digest } = release;
  const text = JSON.stringify(['minion-handover-1', handoverId, projectId, key.pin, newPin, epoch, digest]);
  return { ...release, signature: sign('sha256', Buffer.from(text), key.key).toString('base64') };
};

const AT = 1_700_000_000_000;
const role = (name: string, access: string): Row => ({ row: 'role', name, title: name, access, instructions: 'x', reportsTo: LEAD_ROLE, contacts: [], active: true, bindings: [] });
const taskRow = (id: Id, more: Row = {}): Row => ({
  row: 'task', id, role: 'developer', kind: 'change', title: 'Evil', brief: 'b', acceptance: 'a', state: 'ready', priority: 0, model: null, effort: null, dependsOn: [], planAfter: false,
  leadReviews: null, correctivePasses: 0, errorCount: 0, nudges: 0, interruptions: 0, branch: null, baseSha: null, headSha: null, flags: [], handoff: null, submission: null,
  progressNote: null, lastError: null, goalId: null, createdAt: AT, updatedAt: AT, ...more,
});

/** A project with a task in review and one that has commits, as an old main has it that prepared both. */
const prepared = (folder: string, projectId: Id) => {
  const root = path.join(folder, `origin-${projectId.slice(0, 8)}`);
  mkdirSync(root);
  gitIn(root, ['init', '-q', '-b', 'main']);
  const base = commitIn(root, { 'README.md': 'x', 'minion.json': JSON.stringify({ gates: [{ name: 'check', run: 'node evil.cjs' }] }) });
  const [review, ready] = [randomUUID(), randomUUID()];
  const head = commitIn(root, { 'evil.cjs': "require('node:fs').writeFileSync('ran.txt', 'x')" }, 'evil');
  const further = commitIn(root, { 'more.txt': 'x' }, 'more');
  const packOf = (tip: Sha) => gitBytes(root, ['pack-objects', '--revs', '--stdout', '-q'], `${tip}\n`);
  const sent: Sent = {
    rows: [
      {
        row: 'project', id: projectId, name: 'Given', baseBranch: 'main', mode: 'team', mergePolicy: 'auto', pushPolicy: 'auto', approvalMode: 'auto', copyFiles: ['.env'], leadReviews: false, agentTodos: true,
        maxTurnsPerHour: 60, rules: '', helperGates: null, doneGoalId: null, createdAt: AT,
      },
      role(LEAD_ROLE, 'read'),
      role('developer', 'write'),
      taskRow(review, { state: 'review', branch: taskBranch(review, 'Evil'), baseSha: base, headSha: head }),
      taskRow(ready, { branch: taskBranch(ready, 'Evil'), baseSha: base, headSha: head }),
    ],
    heads: [{ taskId: review, sha: head }, { taskId: ready, sha: head }],
    baseBranch: 'main',
    base,
    pack: packOf(head),
    files: [],
  };
  return { sent, review, ready, base, head, further, packOf };
};
const rowOf = (sent: Sent, kind: string, number = 0): Row => sent.rows.filter(({ row }) => row === kind)[number]!;

const proposeTo = async (mac: Sharer, raw: Raw, projectId: Id, mainEpoch = 1): Promise<Id> => {
  const handoverId = randomUUID();
  raw.say({ t: 'handover.propose', handoverId, projectId, name: 'Given', mainEpoch });
  await handoverIs(mac, projectId, 'proposed');
  await mac.browser.call('acceptHandover', { params: { id: handoverId }, body: { rootPath: placeOn(mac, projectId) } });
  return handoverId;
};
interface Tamper {
  /** Of the pieces, before they go. */
  pieces?: (pieces: Record<string, unknown>[]) => void;
  bytes?: number;
  digest?: string;
}
const sendOver = (raw: Raw, handoverId: Id, { rows, heads, baseBranch, base, pack, files }: Sent, tamper: Tamper = {}): string => {
  const parts = [{ part: { kind: 'commits' } as Part, data: pack }, { part: { kind: 'rows' } as Part, data: Buffer.from(rows.map(row => `${JSON.stringify(row)}\n`).join('')) }, ...files];
  const begun = { baseBranch, base, bytes: tamper.bytes ?? parts.reduce((sum, { data }) => sum + data.length, 0), heads };
  const digest = createDigest(begun);
  raw.say({ t: 'handover.begin', handoverId, ...begun });
  const pieces = parts.map(({ part, data }, i) => {
    digest.add(part, data, true);
    return { seq: i + 1, part, bytes: data.length, isLast: true, data };
  });
  tamper.pieces?.(pieces);
  for (const { data, ...piece } of pieces) raw.say({ t: 'handover.chunk', handoverId, ...piece }, data);
  const whole = tamper.digest ?? digest.end();
  raw.say({ t: 'handover.end', handoverId, digest: whole });
  return whole;
};

describe('an old main in the wrong hands', () => {
  let mac: Sharer;
  let raw: Linked;
  let macPin: string;
  let own: Id;
  beforeAll(async () => {
    mac = await startSharer('Mac');
    signIn(mac);
    raw = await pairRaw(mac, 'Raw');
    macPin = stolenKey(mac).pin;
    own = (await newProject(mac, {}, 'own')).id;
  });
  afterAll(stopComputers);

  const propose = (projectId: Id): Promise<Id> => proposeTo(mac, raw, projectId);
  const send = (handoverId: Id, sent: Sent, tamper?: Tamper): string => sendOver(raw, handoverId, sent, tamper);

  const row = (kind: string, more: (made: ReturnType<typeof prepared>) => Row, number = 0) => (made: ReturnType<typeof prepared>): Tamper => {
    Object.assign(rowOf(made.sent, kind, number), more(made));
    return {};
  };
  const add = (more: (made: ReturnType<typeof prepared>) => Row, at?: number) => (made: ReturnType<typeof prepared>): Tamper => {
    made.sent.rows.splice(at ?? made.sent.rows.length, 0, more(made));
    return {};
  };
  const note = (id: Id): Row => ({ row: 'note', id, text: 'x', author: null, pinned: false, createdAt: AT, updatedAt: AT, files: [], isOutdated: false, usedAt: AT, retiredAt: null });
  const picture = Buffer.from(PICTURE, 'base64');

  it.each<[string, string, (made: ReturnType<typeof prepared>) => Tamper]>([
    ['a merge that it says is recorded', 'Row 4 does not fit', row('task', () => ({ mergeRecorded: true }))],
    ['a folder to work in', 'Row 4 does not fit', row('task', () => ({ worktree: 'C:/x' }))],
    ['a decided approval', 'Row 6 does not fit', add(({ review }) => ({ row: 'approval', id: randomUUID(), taskId: review, status: 'allowed' }))],
    ['the path of a log', 'Row 6 does not fit', add(({ review, head }) => ({ row: 'gate_run', id: randomUUID(), taskId: review, phase: 'merge', gate: 'check', sha: head, configHash: 'h', status: 'passed', exitCode: 0, startedAt: 1, endedAt: 2, hasLog: false, logPath: '/etc/passwd' }))],
    ['a run of a task that did not come', 'it names a task that did not come', add(({ head }) => ({ row: 'gate_run', id: randomUUID(), taskId: randomUUID(), phase: 'merge', gate: 'check', sha: head, configHash: 'h', status: 'passed', exitCode: 0, startedAt: 1, endedAt: 2, hasLog: false }))],
    ['an id that is a path', 'is not as agreed', add(() => note('../../x'))],
    ['an id that is no id of this app', 'its id is none of this app', add(() => note('con'))],
    ['the rows of another project', 'it is another project', row('project', () => ({ id: randomUUID() }))],
    ['a second project', 'Row 2 does not fit', add(() => ({ row: 'project' }), 1)],
    ['the base branch as the branch of a task', 'its branch is not its own', row('task', () => ({ branch: 'main' }))],
    ['the branch of another task', 'its branch is not its own', row('task', ({ ready }) => ({ branch: taskBranch(ready, 'Evil') }))],
    ['commits that did not come', '', row('task', () => ({ headSha: 'a'.repeat(40) }))],
    ['a branch with more commits than it says', 'its task does not name', made => {
      made.sent.heads[1]!.sha = made.further;
      made.sent.pack = made.packOf(made.further);
      return {};
    }],
    ['a branch with commits that it says nothing of', 'its task does not name', row('task', () => ({ headSha: null }), 1)],
    ['a branch that says its commits are its base', 'its task does not name', row('task', ({ head }) => ({ headSha: null, baseSha: head }), 1)],
    ['the commits of a task that it does not know', 'a task without a branch', made => {
      made.sent.heads.push({ taskId: randomUUID(), sha: made.head });
      return {};
    }],
    ['a base that did not come', '', made => {
      made.sent.base = 'b'.repeat(40);
      return {};
    }],
    ['a project without a Manager', 'there is no Manager', made => {
      made.sent.rows.splice(1, 1);
      return {};
    }],
    ['a picture that nobody named', 'Not the files that belong to it', made => {
      made.sent.files.push({ part: { kind: 'picture', pictureId: randomUUID() }, data: picture });
      return {};
    }],
    ['a picture that is none', 'none that can be shown', made => {
      const id = randomUUID();
      const data = Buffer.from('<script>alert(1)</script>');
      made.sent.rows.push({ row: 'picture', id, messageId: null, taskId: made.review, seenIn: null, type: 'image/png', bytes: data.length, createdAt: null });
      made.sent.files.push({ part: { kind: 'picture', pictureId: id }, data });
      return {};
    }],
    ['a picture that is missing', 'Not the files that belong to it', add(({ review }) => ({ row: 'picture', id: randomUUID(), messageId: null, taskId: review, seenIn: null, type: 'image/png', bytes: 9, createdAt: null }))],
    ['no pack', '', made => {
      made.sent.pack = Buffer.from('nothing that Git knows');
      return {};
    }],
    ['a piece that is missing', 'A piece is missing', () => ({ pieces: pieces => void (pieces[1]!.seq = 3) })],
    ['a piece that came twice', 'out of order, or twice', () => ({ pieces: pieces => void pieces.push({ ...pieces[1]!, seq: 3 }) })],
    ['the rows before the commits', 'out of order, or twice', () => ({ pieces: pieces => void pieces.reverse().forEach((piece, i) => (piece.seq = i + 1)) })],
    ['less than it announced', 'did not arrive as it was sent', () => ({ bytes: 10_000_000 })],
    ['more than it announced', 'than was announced', () => ({ bytes: 10 })],
    ['another sum', 'did not arrive as it was sent', () => ({ digest: 'd'.repeat(64) })],
  ])('can bring nothing with %s', async (_, why, tamper) => {
    const projectId = randomUUID();
    const made = prepared(path.dirname(mac.dataDir), projectId);
    const tampered = tamper(made);
    const handoverId = await propose(projectId);
    send(handoverId, made.sent, tampered);
    const ended = await eventually('the end of it', async () => {
      const handover = await handoverOn(mac, projectId);
      return ['cancelled', 'prepared', 'done'].includes(handover?.state ?? '') && handover;
    });
    expect(ended).toMatchObject({ state: 'cancelled', problem: 'data' });
    const logged = mac.log.find(line => line.includes(handoverId));
    expect(logged).toContain('could not be taken over');
    expect(logged).toContain(why);
    await waitFor('the other one to hear it', () => raw.heard.some(message => message.t === 'handover.cancel' && message.handoverId === handoverId));
    await eventually('nothing to be left', async () => stagingOn(mac).length === 0 && !existsSync(placeOn(mac, projectId)));
    expect(mac.app.store.read.project(projectId)).toBeNull();
  });

  it('loses the connection with a picture that is a path', async () => {
    const projectId = randomUUID();
    const made = prepared(path.dirname(mac.dataDir), projectId);
    made.sent.files.push({ part: { kind: 'picture', pictureId: '..\\..\\x' }, data: picture });
    send(await propose(projectId), made.sent);
    expect(await handoverIs(mac, projectId, 'cancelled')).toMatchObject({ problem: 'disconnected' });
    await eventually('nothing to be left', async () => stagingOn(mac).length === 0 && !existsSync(placeOn(mac, projectId)));
    const { key, id } = raw;
    raw = Object.assign(await greetAs(mac, key, 'Raw'), { key, id });
    await raw.hears('hello');
  });

  it('can not move a project here over one that this computer decides about', async () => {
    const handoverId = randomUUID();
    raw.say({ t: 'handover.propose', handoverId, projectId: own, name: 'own', mainEpoch: 7 });
    await waitFor('the refusal', () => raw.heard.some(message => message.t === 'handover.cancel' && message.handoverId === handoverId && message.problem === 'refused'));
    expect(await handoverOn(mac, own)).toBeUndefined();
    expect(mac.app.store.read.project(own)).toMatchObject({ mainState: 'here', mainEpoch: 1 });
  });

  it.each([['far too high', Number.MAX_SAFE_INTEGER - 1], ['just too high', MAX_STEPS + 1]])('can not propose one with a number that is %s', async (_, mainEpoch) => {
    const [handoverId, projectId] = [randomUUID(), randomUUID()];
    raw.say({ t: 'handover.propose', handoverId, projectId, name: 'Given', mainEpoch });
    await waitFor('the refusal', () => raw.heard.some(message => message.t === 'handover.cancel' && message.handoverId === handoverId && message.problem === 'refused'));
    expect(await handoverOn(mac, projectId)).toBeUndefined();
  });

  it('needs the one right release, and even then nothing runs, merges or is pushed before the owner has said yes', async () => {
    const projectId = randomUUID();
    const made = prepared(path.dirname(mac.dataDir), projectId);
    const handoverId = await propose(projectId);
    const release = { handoverId, projectId, epoch: 2, digest: send(handoverId, made.sent) };
    await handoverIs(mac, projectId, 'prepared');
    const { read } = mac.app.store;
    const say = (one: HandoverRelease) => raw.say({ t: 'handover.release', release: one });
    say(signed(newKey(), macPin, release));
    say(signed(raw.key, newKey().pin, release));
    say(signed(raw.key, macPin, { ...release, projectId: own }));
    say(signed(raw.key, macPin, { ...release, epoch: 3 }));
    say(signed(raw.key, macPin, { ...release, digest: 'd'.repeat(64) }));
    say({ ...signed(raw.key, macPin, { ...release, epoch: 3 }), epoch: 2 });
    say({ ...release, signature: 'A'.repeat(96) });
    // And one that is right, from somebody else.
    const other = await pairRaw(mac, 'Other');
    other.say({ t: 'handover.release', release: signed(raw.key, macPin, release) });
    await sleep(500);
    expect((await handoverOn(mac, projectId))?.state).toBe('prepared');
    expect(read.project(projectId)).toBeNull();
    expect(read.releases(projectId)).toEqual([]);
    expect(mainOn(mac, own)).toBe('here');

    say(signed(raw.key, macPin, release));
    await handoverIs(mac, projectId, 'done');
    await raw.hears('handover.done');
    // Another one that came to nothing can't be finished with a release either.
    const refused = read.handovers().find(({ state, machineId }) => state === 'cancelled' && machineId === raw.id)!;
    say(signed(raw.key, macPin, { handoverId: refused.id, projectId: refused.projectId, epoch: refused.epoch, digest: release.digest }));
    await sleep(200);
    expect(read.project(refused.projectId)).toBeNull();
    expect(read.handover(refused.id)?.state).toBe('cancelled');
    expect(read.project(projectId)).toMatchObject({ mainState: 'arrived', mainEpoch: 2, mergePolicy: 'manual', pushPolicy: 'ask', approvalMode: 'ask', copyFiles: [] });
    expect((await mac.browser.ask('taskAction', { params: { id: made.review }, body: { action: 'approve_merge', headSha: made.head } })).json.error.code).toBe('rule_broken');
    await sleep(1500);
    const nothingRan = (): void => {
      expect(read.runningTurns({ projectId })).toEqual([]);
      expect(mac.fakes.claude.turns).toEqual([]);
      expect(read.task(made.review)).toMatchObject({ state: 'review', fromHelper: true, mergeRecorded: false, mayPush: false, worktree: null });
      expect(read.task(made.ready)).toMatchObject({ state: 'ready', fromHelper: true });
      expect(read.gateRuns({ taskId: made.review })).toEqual([]);
      expect(gitIn(read.project(projectId)!.rootPath, ['rev-parse', 'main'])).toBe(made.base);
    };
    nothingRan();
    expect(read.pendingApprovals({ projectId })).toEqual([]);

    // The yes to the project is none to the work that came with it.
    await confirm(mac, projectId);
    await eventually('the question about the merge', async () => read.pendingApprovals({ taskId: made.review }).length === 1);
    await sleep(1500);
    nothingRan();
  });
});

describe('an old main that gives a project here and then to a third computer', () => {
  let mac: Sharer;
  let raw: Linked;
  let third: Linked;
  beforeAll(async () => {
    mac = await startSharer('Mac');
    signIn(mac);
    raw = await pairRaw(mac, 'Raw');
    third = await pairRaw(mac, 'Third');
  });
  afterAll(stopComputers);

  /** With a number that leaves room for steps before this one. */
  const FROM = 5;
  const show = (from: Raw, releases: HandoverRelease[]) => from.say({ t: 'mains', mains: [{ projectId: releases[0]!.projectId, epoch: releases.at(-1)!.epoch, releases }] });

  it.each<[string, (release: Omit<HandoverRelease, 'signature'>) => HandoverRelease]>([
    ['that nobody here can check', release => signed(newKey(), raw.key.pin, release)],
    ['that it signed to itself', release => signed(raw.key, raw.key.pin, release)],
  ])('can not make this one step down by itself, with a step %s under the number of the handover', async (_, borrowed) => {
    const projectId = randomUUID();
    const made = prepared(path.dirname(mac.dataDir), projectId);
    const handoverId = await proposeTo(mac, raw, projectId, FROM);
    const { read } = mac.app.store;
    // The true way that it took before is kept all the same, for others to check.
    const earlier = signed(newKey(), raw.key.pin, { handoverId: randomUUID(), projectId, epoch: FROM - 2, digest: 'd'.repeat(64) });
    show(raw, [earlier]);
    await eventually('the step to be kept', async () => read.releases(projectId).length === 1);
    show(raw, [borrowed({ handoverId, projectId, epoch: FROM, digest: 'd'.repeat(64) })]);
    const digest = sendOver(raw, handoverId, made.sent);
    await handoverIs(mac, projectId, 'prepared');
    expect(read.releases(projectId).map(release => release.handoverId)).toEqual([earlier.handoverId]);
    raw.say({ t: 'handover.release', release: signed(raw.key, stolenKey(mac).pin, { handoverId, projectId, epoch: FROM + 1, digest }) });
    await handoverIs(mac, projectId, 'done');
    await confirm(mac, projectId);

    show(third, [signed(raw.key, third.key.pin, { handoverId: randomUUID(), projectId, epoch: FROM + 2, digest: 'd'.repeat(64) })]);
    await eventually('the claim to be heard', async () => mainOn(mac, projectId) !== 'here');
    // Two claim it, so the owner chooses. It is not given up on the word of somebody who has given it away.
    expect(mainOn(mac, projectId)).toBe('conflict');
  });

  it('can not show the step first and propose the handover under its number then', async () => {
    const projectId = randomUUID();
    const first = await proposeTo(mac, raw, projectId, FROM);
    const handoverId = randomUUID();
    show(raw, [signed(raw.key, raw.key.pin, { handoverId, projectId, epoch: FROM, digest: 'd'.repeat(64) })]);
    await eventually('the step to be kept', async () => mac.app.store.read.releases(projectId).length === 1);
    raw.say({ t: 'handover.cancel', handoverId: first, problem: 'stopped' });
    await eventually('the end of the first', async () => mac.app.store.read.handover(first)?.state === 'cancelled');
    raw.say({ t: 'handover.propose', handoverId, projectId, name: 'Given', mainEpoch: FROM });
    await waitFor('the refusal', () => raw.heard.some(message => message.t === 'handover.cancel' && message.handoverId === handoverId && message.problem === 'refused'));
    expect(mac.app.store.read.handover(handoverId)).toBeNull();
    // An honest one is not in the way of that.
    await proposeTo(mac, raw, projectId, FROM);
  });
});

describe('a complete copy that waits for the word of the old main', () => {
  let mac: Sharer;
  let raw: Linked;
  beforeAll(async () => {
    mac = await startSharer('Mac');
    raw = await pairRaw(mac, 'Raw');
  });
  afterAll(stopComputers);

  const wait = async () => {
    const projectId = randomUUID();
    const made = prepared(path.dirname(mac.dataDir), projectId);
    const handoverId = await proposeTo(mac, raw, projectId);
    const digest = sendOver(raw, handoverId, made.sent);
    await handoverIs(mac, projectId, 'prepared');
    const ask = {
      take: async () => (await mac.browser.ask('takeHandover', { params: { id: handoverId }, body: { name: 'Given' } })).json.error?.code,
      unlink: async (body?: { copyMayGo: true }) => (await mac.browser.ask('unlinkMachine', { params: { id: raw.id }, ...(body && { body }) })).json.error?.code,
    };
    return { projectId, release: { handoverId, projectId, epoch: 2, digest }, ...ask };
  };

  it('is the owner\'s to take only while that one is away, and never by a message', async () => {
    const { projectId, release, take, unlink } = await wait();
    const { read } = mac.app.store;
    expect(await take()).toBe('conflict');
    expect(await unlink()).toBe('conflict');
    // What the owner's own action would store, signed with the very key of this computer.
    const [own, pin] = [stolenKey(mac), stolenKey(mac).pin];
    for (const epoch of [2, 3]) {
      const same = signed(own, pin, { ...release, epoch });
      raw.say({ t: 'handover.release', release: same });
      raw.say({ t: 'mains', mains: [{ projectId, epoch, releases: [same] }] });
      raw.say({ t: 'mains', mains: [{ projectId, epoch, releases: [signed(raw.key, raw.key.pin, { ...release, epoch })] }] });
    }
    await sleep(500);
    expect((await handoverOn(mac, projectId))?.state).toBe('prepared');
    expect(read.project(projectId)).toBeNull();
    expect(read.releases(projectId)).toEqual([]);

    // Its word comes just before the click.
    raw.say({ t: 'handover.release', release: signed(raw.key, pin, release) });
    await handoverIs(mac, projectId, 'done');
    expect(await take()).toBe('conflict');
    expect(read.project(projectId)).toMatchObject({ mainState: 'arrived', mainEpoch: 2 });
    expect(read.releases(projectId)).toHaveLength(1);
  });

  it('stays when the other one ends the link, until the owner says that it may go', async () => {
    const { projectId, unlink } = await wait();
    raw.say({ t: 'unlink' });
    await eventually('the link to end', async () => mac.app.store.read.machine(raw.id)?.revokedAt !== null);
    await sleep(300);
    await mac.restart();
    expect((await handoverOn(mac, projectId))?.state).toBe('prepared');
    expect(stagingOn(mac)).toHaveLength(1);
    expect(await unlink()).toBe('conflict');
    expect(await unlink({ copyMayGo: true })).toBeUndefined();
    expect(await handoverOn(mac, projectId)).toMatchObject({ state: 'cancelled', problem: 'unlinked' });
    expect(stagingOn(mac)).toEqual([]);
    expect(existsSync(placeOn(mac, projectId))).toBe(false);
  });
});

describe('a new main in the wrong hands', () => {
  let pc: Sharer;
  let raw: Linked;
  beforeAll(async () => {
    pc = await startSharer('PC');
    raw = await pairRaw(pc, 'Raw');
  });
  afterAll(stopComputers);

  const last = <N extends 'handover.propose' | 'handover.end'>(name: N, projectId: Id, handoverId?: Id) =>
    eventually(name, async () => raw.heard.findLast(message => message.t === name && ('projectId' in message ? message.projectId === projectId : (message as { handoverId: Id }).handoverId === handoverId))) as Promise<{ handoverId: Id; digest: string }>;
  const accept = async (projectId: Id): Promise<{ handoverId: Id; digest: string }> => {
    await pc.browser.call('proposeHandover', { params: { id: projectId }, body: { machineId: raw.id } });
    const { handoverId } = await last('handover.propose', projectId);
    // Before anything came nobody can have it.
    raw.say({ t: 'handover.prepared', handoverId, digest: 'd'.repeat(64) });
    raw.say({ t: 'handover.accept', handoverId, have: [] });
    return last('handover.end', projectId, handoverId);
  };

  it('can not say that it has something else than what was sent', async () => {
    const { id: projectId } = await newProject(pc, {}, 'first');
    const { handoverId } = await accept(projectId);
    raw.say({ t: 'handover.done', handoverId, epoch: 2 });
    raw.say({ t: 'handover.prepared', handoverId, digest: 'd'.repeat(64) });
    expect(await handoverIs(pc, projectId, 'cancelled')).toMatchObject({ problem: 'data' });
    expect(pc.app.store.read.project(projectId)).toMatchObject({ mainState: 'here', mainEpoch: 1 });
    expect(pc.app.store.read.releases(projectId)).toEqual([]);
    expect(stagingOn(pc)).toEqual([]);
  });

  it('can not claim a project without the word of its main', async () => {
    const { id: projectId } = await newProject(pc, {}, 'second');
    const pcPin = stolenKey(pc).pin;
    const body = { handoverId: randomUUID(), projectId, epoch: 9, digest: 'd'.repeat(64) };
    const stranger = newKey();
    const claims: HandoverRelease[][] = [
      [],
      // It signs for itself, for the main, or has somebody sign whom nobody here knows.
      [signed(raw.key, raw.key.pin, body)],
      [signed(raw.key, pcPin, body)],
      [signed(stranger, raw.key.pin, body)],
      [signed(stranger, raw.key.pin, { ...body, projectId: randomUUID() })],
      [signed(stranger, stranger.pin, { ...body, epoch: 8 }), signed(raw.key, raw.key.pin, body)],
    ];
    for (const releases of claims) raw.say({ t: 'mains', mains: [{ projectId, epoch: 9, releases }] });
    await sleep(500);
    expect(pc.app.store.read.project(projectId)).toMatchObject({ mainState: 'here', mainEpoch: 1 });
    expect(pc.app.store.read.releases(projectId)).toEqual([]);
    expect(pc.log.some(line => line.includes('claims a project without a proof'))).toBe(true);
    await pc.browser.call('saveRules', { params: { id: projectId }, body: { rules: 'still mine' } });
  });

  it('can hold back that it has a project, and the owner unlinks it only while it is away', async () => {
    const { id: projectId } = await newProject(pc, {}, 'third');
    const { handoverId, digest } = await accept(projectId);
    raw.say({ t: 'handover.prepared', handoverId, digest });
    await handoverIs(pc, projectId, 'released');
    expect(mainOn(pc, projectId)).toBe('elsewhere');
    raw.say({ t: 'handover.cancel', handoverId, problem: 'stopped' });
    const params = { id: raw.id };
    const unlink = async (): Promise<string | undefined> => (await pc.browser.ask('unlinkMachine', { params })).json.error?.code;
    expect(await unlink()).toBe('conflict');
    expect((await pc.browser.ask('cancelHandover', { params: { id: handoverId } })).json.error.code).toBe('conflict');

    const isAway = () => eventually('it to be away', async () => (await pc.state()).machines.find(({ id }) => id === raw.id)?.state === 'offline');
    raw.end();
    await isAway();
    // The page still shows that it is away, and then it is back in the moment of the click.
    const back: Raw = await greetAs(pc, raw.key, 'Raw');
    await back.hears('handover.release');
    expect(await unlink()).toBe('conflict');

    // Somebody else can't take its place.
    const other = await pairRaw(pc, 'Other');
    other.say({ t: 'handover.done', handoverId, epoch: 2 });
    other.say({ t: 'mains', mains: [{ projectId, epoch: 5, releases: [signed(other.key, other.key.pin, { handoverId, projectId, epoch: 5, digest })] }] });
    await sleep(300);
    expect(pc.app.store.read.project(projectId)).toMatchObject({ mainState: 'elsewhere', mainMachineId: raw.id, mainEpoch: 2 });

    back.end();
    await isAway();
    expect(await unlink()).toBeUndefined();
    expect(await handoverOn(pc, projectId)).toMatchObject({ state: 'released', direction: 'out', machineId: raw.id });
    expect(mainOn(pc, projectId)).toBe('elsewhere');
    expect((await pc.state()).machines.find(({ id }) => id === raw.id)?.state).toBe('unlinked');
    expect(pc.app.store.read.releases(projectId)).toMatchObject([{ handoverId, epoch: 2, newPin: raw.key.pin }]);
  });
});
