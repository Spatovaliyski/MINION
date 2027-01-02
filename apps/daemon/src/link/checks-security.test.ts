import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGates } from '@orc/gates';
import { LINK_MAX_OPEN_JOBS, type Id, type Lending, type LinkMessage } from '@orc/contracts';
import { namesIn } from '../machine/diskTree.ts';
import { testPlatform } from '../testing/bench.ts';
import { createNotes, isBeating, lend } from './testing/check-bench.ts';
import { eventually, greetAs, pairRaw, stopComputers, type Raw } from './testing/link-bench.ts';
import { commitIn, errorsOf, gitBytes, gitIn, placeIn, speaker, startSharer } from './testing/share-bench.ts';
import type { LinkOptions } from './link.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const PROJECT = 'p1';
const SECRET = `sk-ant-api03-${'a1B2'.repeat(20)}`;

/** A helper whose main says whatever it likes. */
const startHelper = async (options: LinkOptions = {}) => {
  const mac = await startSharer('Mac', options);
  const notes = createNotes(mac);
  const root = path.join(path.dirname(mac.dataDir), 'theirs');
  mkdirSync(root);
  gitIn(root, ['init', '-q', '-b', 'main']);
  const files: Record<string, string> = notes.files();
  const config = JSON.parse(files['minion.json']!) as { gates: object[] };
  config.gates.push({ name: 'prints', run: 'node prints.cjs' });
  Object.assign(files, { 'minion.json': JSON.stringify(config), 'prints.cjs': `console.log('Key ${SECRET}');` });
  const base = commitIn(root, files);
  const configHash = createGates({ platform: testPlatform(mac.dataDir) }).parseConfig(files['minion.json']!).hash!;
  const data = gitBytes(root, ['pack-objects', '--revs', '--stdout', '-q'], `${base}\n`);

  const main = async (name: string, lending: Partial<Lending> = {}, linkSlots?: number) => {
    const raw = await pairRaw(mac, name);
    await lend(mac, raw.id, lending, linkSlots);
    raw.say({ t: 'projects', projects: [{ projectId: PROJECT, name: 'Theirs', mainEpoch: 1, roles: [] }] });
    await eventually('the copy', async () => mac.app.store.read.projectCopies(raw.id).length === 1);
    return raw;
  };
  const heard = <N extends LinkMessage['t']>(raw: Raw, name: N, jobId: Id) =>
    eventually(name, async () => raw.heard.find(message => message.t === name && 'jobId' in message && message.jobId === jobId) as Extract<LinkMessage, { t: N }> | undefined);
  const offer = (raw: Raw, jobId: Id, more: object = {}) => {
    const talk = speaker(raw, jobId, 1);
    talk.say('job.offer', { projectId: PROJECT, mainEpoch: 1, work: { kind: 'check' }, foreign: false, full: false, ...more });
    return talk;
  };
  const refusal = async (raw: Raw, jobId: Id, more: object = {}) => {
    offer(raw, jobId, more);
    return (await heard(raw, 'job.refused', jobId)).why;
  };
  /** A check as far as its commits. */
  const give = async (raw: Raw, jobId: Id, more: object = {}) => {
    const talk = offer(raw, jobId, more);
    await heard(raw, 'job.accepted', jobId);
    talk.say('sync.want', { baseBranch: 'main', base, head: null });
    await heard(raw, 'sync.have', jobId);
    talk.pack(base, data);
    await heard(raw, 'sync.ready', jobId);
    return talk;
  };
  const jobsHere = () => mac.app.store.read.openRemoteJobs({ direction: 'in' }).map(({ id }) => id);
  return { mac, notes, base, main, heard, offer, refusal, give, jobsHere, run: { sha: base, base, configHash } };
};

describe('a helper', () => {
  it('accepts no more than its limit for all of them together, whatever its mains believe', async () => {
    const { mac, main, offer, refusal, heard, jobsHere } = await startHelper();
    const { store } = mac.app;
    const [a, b] = [await main('A', {}, 3), await main('B', {}, 3)];
    expect(await refusal(a, 'agent', { work: { kind: 'change', taskId: 't', role: 'backend', accountKey: 'a'.repeat(64) } })).toBe('lending');
    expect(await refusal(a, 'foreign', { foreign: true })).toBe('foreign');
    expect(await refusal(a, 'full', { full: true })).toBe('full');
    expect(await refusal(a, 'old', { mainEpoch: 2 })).toBe('project');
    expect(await refusal(a, 'other', { projectId: 'p2' })).toBe('project');
    const told = (raw: Raw) => raw.heard.flatMap(message => (message.t === 'offer' ? [`${message.free} of ${message.slots}`] : [])).at(-1);
    await eventually('both to hear that nothing runs', async () => told(a) === '3 of 3' && told(b) === '3 of 3');
    offer(a, 'a1');
    await heard(a, 'job.accepted', 'a1');
    // That of the other one is in use for it as well.
    await eventually('both to hear of the job', async () => told(a) === '2 of 3' && told(b) === '2 of 3');
    offer(b, 'b1');
    await heard(b, 'job.accepted', 'b1');
    // Both want the last one at once.
    offer(a, 'a2');
    offer(b, 'b2');
    const answers = [[a, 'a2'], [b, 'b2']] as const;
    const said = await Promise.all(answers.map(([raw, id]) => eventually(id, async () => raw.heard.find(message => (message.t === 'job.accepted' || message.t === 'job.refused') && message.jobId === id))));
    expect(said.map(({ t }) => t).toSorted()).toEqual(['job.accepted', 'job.refused']);
    expect(said.find(({ t }) => t === 'job.refused')).toMatchObject({ why: 'slots' });
    expect(jobsHere()).toHaveLength(3);
    // Neither has room, whoever has the most.
    expect([await refusal(a, 'a3'), await refusal(b, 'b3')]).toEqual(['slots', 'slots']);
    // A number counts once, also after its end.
    speaker(b, 'b1', 1).say('job.offer', { projectId: PROJECT, mainEpoch: 1, work: { kind: 'check' }, foreign: false, full: false });
    await heard(b, 'job.gone', 'b1');
    expect(store.read.remoteJob(a.id, 'a1')).toMatchObject({ kind: 'check', role: null, isFull: false, isForeign: false, accountId: null, taskId: null });

    // More than that many open ones are never taken, even if the slots allowed it.
    store.tx(w => {
      for (let i = 0; i < LINK_MAX_OPEN_JOBS; i++) w.createRemoteJob({ machineId: b.id, id: `many-${i}`, direction: 'in', projectId: PROJECT, taskId: null, kind: 'check', epoch: 1, createdAt: 1 });
    });
    expect(await refusal(b, 'b4')).toBe('busy');
  });

  it('ends at once what a changed choice no longer covers, and nothing else', async () => {
    const { mac, notes, main, give, heard, jobsHere, run } = await startHelper();
    const raw = await main('A', { foreign: true, full: true });
    notes.hold('typecheck');
    notes.hold('boundaries');
    (await give(raw, 'foreign', { foreign: true })).say('check.run', { ...run, gates: ['typecheck'] });
    (await give(raw, 'full', { full: true })).say('check.run', { ...run, gates: ['boundaries'] });
    await eventually('both to run', async () => notes.beats('typecheck') > 0 && notes.beats('boundaries') > 0);
    expect(mac.app.store.read.remoteJob(raw.id, 'foreign')).toMatchObject({ isForeign: true, isFull: false });

    await lend(mac, raw.id, { foreign: false, full: true });
    await heard(raw, 'job.gone', 'foreign');
    expect([await isBeating(notes, 'typecheck'), await isBeating(notes, 'boundaries')]).toEqual([false, true]);
    expect(jobsHere()).toEqual(['full']);

    await lend(mac, raw.id);
    await heard(raw, 'job.gone', 'full');
    expect([await isBeating(notes, 'boundaries'), jobsHere()]).toEqual([false, []]);
    expect(raw.heard.some(({ t }) => t === 'check.done')).toBe(false);
  });

  it('goes on for a while without its main, tells it everything again, and ends when it stays away', async () => {
    const { mac, notes, main, give, jobsHere, run } = await startHelper({ transfer: { graceMs: 1500 } });
    const raw = await main('A');
    notes.hold('typecheck');
    (await give(raw, 'j')).say('check.run', { ...run, gates: ['typecheck', 'boundaries'] });
    await eventually('the gate to run', async () => notes.beats() > 0);
    raw.end();
    notes.letGo('typecheck');
    await eventually('the next one', async () => notes.ran(mac).length === 2);
    const back = await greetAs(mac, raw.key, 'A');
    expect((await back.hears('resume')).jobs).toMatchObject([{ jobId: 'j', epoch: 1 }]);
    await new Promise(resolve => setTimeout(resolve, 300));
    // Not before it is asked for.
    expect(back.heard.filter(({ t }) => t.startsWith('check.'))).toEqual([]);
    back.say({ t: 'job.go', jobId: 'j', epoch: 1, from: 1 });
    await back.hears('check.done');
    const said = back.heard.flatMap(message => (message.t === 'check.gate' ? [`${message.gate} ${message.status}`] : []));
    expect(said).toEqual(['typecheck running', 'typecheck passed', 'boundaries running', 'boundaries passed']);
    back.say({ t: 'job.gone', jobId: 'j', epoch: 1 });
    await eventually('the end', async () => jobsHere().length === 0);

    notes.hold('typecheck');
    const before = notes.beats();
    const second = speaker(back, 'k', 1);
    second.say('job.offer', { projectId: PROJECT, mainEpoch: 1, work: { kind: 'check' }, foreign: false, full: false });
    await back.hears('job.accepted');
    second.say('sync.want', { baseBranch: 'main', base: run.base, head: null });
    await back.hears('sync.have');
    const { root, repo } = placeIn(mac, raw.id, PROJECT);
    second.pack(run.base, gitBytes(repo, ['pack-objects', '--revs', '--stdout', '-q'], `${run.base}\n`));
    await back.hears('sync.ready');
    second.say('check.run', { ...run, gates: ['typecheck'] });
    await eventually('the gate to run', async () => notes.beats() > before);
    back.end();
    await eventually('it to give up', async () => jobsHere().length === 0);
    // Ending a program takes a moment on a busy computer.
    await eventually('its program to end', async () => !(await isBeating(notes)));
    expect(mac.isAwake()).toBe(false);
    const last = await greetAs(mac, raw.key, 'A');
    expect((await last.hears('resume')).jobs).toEqual([]);
    await eventually('its folders to be gone', async () => (await namesIn(path.join(root, 'checks'))).length === 0);
  });

  it('runs nothing but the named gates of the very config and commit it was sent, and stops on a word', async () => {
    const { notes, main, give, offer, heard, run, mac } = await startHelper();
    const raw = await main('A', {}, 4);
    const problemOf = async (jobId: Id) => (await heard(raw, 'check.done', jobId)).failure?.problem;
    (await give(raw, 'gate')).say('check.run', { ...run, gates: ['typecheck', 'rm -rf'.replaceAll(' ', '')] });
    expect(await problemOf('gate')).toBe('config');
    (await give(raw, 'hash')).say('check.run', { ...run, configHash: 'x', gates: ['typecheck'] });
    expect(await problemOf('hash')).toBe('config');
    (await give(raw, 'sha')).say('check.run', { ...run, sha: 'b'.repeat(40), gates: ['typecheck'] });
    expect(await problemOf('sha')).toBe('commits');
    const none = offer(raw, 'none');
    await heard(raw, 'job.accepted', 'none');
    none.say('check.run', { ...run, gates: ['typecheck'] });
    expect(await problemOf('none')).toBe('commits');
    // Once for each job.
    none.say('check.run', { ...run, gates: ['typecheck'] });
    await eventually('the refusal', async () => errorsOf(raw).length === 1);
    expect([errorsOf(raw), notes.ran(mac)]).toEqual([['forbidden'], []]);
    for (const jobId of ['gate', 'hash', 'sha', 'none']) raw.say({ t: 'job.gone', jobId, epoch: 1 });

    (await give(raw, 'prints')).say('check.run', { ...run, gates: ['prints'] });
    expect((await heard(raw, 'check.done', 'prints')).failure).toBeNull();
    const said = raw.heard.flatMap(message => (message.t === 'check.gate' && message.status === 'passed' ? [message.tail] : []));
    expect(said).toEqual([expect.stringContaining('Key [redacted]')]);
    expect(JSON.stringify(raw.heard)).not.toContain(SECRET);
    raw.say({ t: 'job.gone', jobId: 'prints', epoch: 1 });

    notes.hold('typecheck');
    const held = await give(raw, 'held');
    held.say('check.run', { ...run, gates: ['typecheck'] });
    await eventually('the gate to run', async () => notes.beats() > 0);
    held.say('check.stop');
    await heard(raw, 'job.gone', 'held');
    expect(await isBeating(notes)).toBe(false);
  });
});
