import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connected, eventually, everythingStored, pair, pairRaw, stopComputers } from './testing/link-bench.ts';
import { approve, beating, createNotes, inState, isBeating, lend, runsOf, startCheckers, submit } from './testing/check-bench.ts';
import { commitIn, errorsOf, gitIn, newProject, placeIn, share, speaker, startSharer } from './testing/share-bench.ts';
import { namesIn } from '../machine/diskTree.ts';
import { releaseHold } from '../tasks/holds.ts';
import { step } from '../tasks/steps.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

describe('the checks of a project that a helper shares', () => {
  it('run there first and count for the review, while the merge still runs all of them here', async () => {
    const { pc, mac, project, notes, pcId, macId, ran, helperJobs } = await startCheckers();
    notes.hold('typecheck');
    const { id, headSha } = submit(pc, project);
    await eventually('the gate to run there', async () => notes.beats() > 0);
    expect(ran()).toEqual(['typecheck Mac']);
    expect(mac.isAwake()).toBe(true);
    expect([mac.app.working(), pc.app.working()]).toEqual([{ own: 0, others: ['PC'] }, { own: 0, others: [] }]);
    expect((await pc.machine(mac)).running).toEqual({ there: 1, here: 0 });
    expect(pc.app.store.read.gateRuns({ taskId: id }).filter(run => run.status === 'running')).toMatchObject([{ gate: 'typecheck', machineId: macId, sha: headSha }]);
    notes.hold('test');
    notes.letGo('typecheck');
    await eventually('the gate to run here', async () => notes.beats('test') > 0);
    expect(pc.app.working()).toEqual({ own: 1, others: [] });
    notes.letGo('test');

    await inState(pc, id, 'review');
    expect(ran()).toEqual(['typecheck Mac', 'boundaries Mac', 'test PC']);
    expect(pc.app.working()).toEqual({ own: 0, others: [] });
    expect(runsOf(pc, id)).toEqual(['verify checkout and setup passed there', 'verify typecheck passed there', 'verify boundaries passed there', 'verify checkout and setup passed here', 'verify test passed here']);
    const run = pc.app.store.read.gateRuns({ taskId: id }).find(({ gate }) => gate === 'typecheck')!;
    expect(run.endedAt! - run.startedAt).toBeGreaterThan(0);
    const log = await pc.browser.call('gateRunLog', { params: { id: run.id }, query: {} });
    expect(log.lines).toEqual(['[Ran on Mac.]', 'checked typecheck']);

    await eventually('it to be over there', async () => helperJobs().length === 0 && !mac.isAwake());
    const { root, repo } = placeIn(mac, pcId, project.id);
    await eventually('its folder to be gone', async () => (await namesIn(path.join(root, 'checks'))).length === 0 && !gitIn(repo, ['worktree', 'list']).includes('checks'));

    notes.clear();
    approve(pc, id);
    await inState(pc, id, 'merged');
    expect(ran()).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);
  });

  it('tell the worker at once what failed on either side', async () => {
    const { pc, project, ran } = await startCheckers();
    const { id } = submit(pc, project, { 'broken.txt': 'x' });
    expect(await inState(pc, id, 'ready')).toMatchObject({ lastError: 'The checks "typecheck", "boundaries", "test" failed' });
    expect(ran()).toEqual(['typecheck Mac', 'boundaries Mac', 'test PC']);
    const [message] = pc.app.store.read.pendingMessages(project.id, `task:${id}`);
    expect(message?.body).toContain('checked typecheck\n[Ran on another computer.]');
  });

  it('run here when it lends nothing, has no room or is not asked for these gates', async () => {
    const { pc, mac, project, notes, pcId, ran } = await startCheckers({ lending: null });
    await inState(pc, submit(pc, project).id, 'review');
    expect(ran()).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);

    await lend(mac, pcId, {}, 1);
    await eventually('the offer', async () => (await pc.machine(mac)).offer?.free === 1);
    notes.clear();
    notes.hold('typecheck');
    const first = submit(pc, project);
    await eventually('the first to run there', async () => notes.beats() > 0);
    const second = submit(pc, project);
    await eventually('the second to run here', async () => ran().length === 2);
    expect(ran()).toEqual(['typecheck Mac', 'typecheck PC']);
    notes.letGo('typecheck');
    await Promise.all([inState(pc, first.id, 'review'), inState(pc, second.id, 'review')]);

    await pc.browser.call('setProjectMachines', { params: { id: project.id }, body: { helpers: [{ machineId: await mac.id(), sendIgnoredFiles: false }], helperGates: [] } });
    notes.clear();
    await inState(pc, submit(pc, project).id, 'review');
    expect(ran()).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);
  });

  it('send ignored files only when that is on, and say so when a check could not be prepared without them', async () => {
    const config = { setup: 'node setup.cjs' };
    const { pc, mac, project, pcId, macId, ran, notes } = await startCheckers({ config });
    const setup = { 'setup.cjs': "if (require('node:fs').readFileSync('.env', 'utf8') !== 'SECRET=1') process.exit(1);" };
    project.base = commitIn(project.root, setup);
    writeFileSync(path.join(project.root, '.env'), 'SECRET=1');
    await pc.browser.call('setCopyFiles', { params: { id: project.id }, body: { files: ['.env'] } });
    const { id } = submit(pc, project);
    await inState(pc, id, 'review');
    // It is asked no second time for the same.
    expect(ran()).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);
    const failed = pc.app.store.read.gateRuns({ taskId: id }).find(({ machineId }) => machineId === macId)!;
    expect(failed.status).toBe('aborted');
    expect(readFileSync(failed.logPath, 'utf8')).toMatch(/can't be prepared there[^]*Ignored files \(\.env\) were not sent there, because that is switched off for this project and computer/);

    await share(pc, [{ id: macId, ignored: true }], project.id);
    notes.clear();
    await inState(pc, submit(pc, project).id, 'review');
    expect(ran()).toEqual(['typecheck Mac', 'boundaries Mac', 'test PC']);
    const { root } = placeIn(mac, pcId, project.id);
    await eventually('the file to be gone', async () => (await namesIn(path.join(root, 'checks'))).length + (await namesIn(path.join(root, 'notes'))).length + (await namesIn(path.join(root, 'incoming'))).length === 0);
  });
});

describe('a helper that stops in the middle', () => {
  it.each(['lending off', 'link off', 'unlinked there', 'unlinked here', 'closed'] as const)('ends its programs at once, and the check runs here (%s)', async how => {
    const { pc, mac, project, notes, pcId, macId, ran, helperJobs } = await startCheckers();
    notes.hold('typecheck');
    const { id } = submit(pc, project);
    await eventually('the gate to run there', async () => notes.beats() > 0);
    if (how === 'lending off') await lend(mac, pcId, { mode: 'off' });
    if (how === 'link off') await mac.browser.call('turnOffLink');
    if (how === 'unlinked there') await mac.browser.call('unlinkMachine', { params: { id: pcId } });
    if (how === 'unlinked here') await pc.browser.call('unlinkMachine', { params: { id: macId } });
    if (how === 'closed') await mac.app.stop();
    await eventually('it to run here', async () => ran().length === 2);
    expect(ran()).toEqual(['typecheck Mac', 'typecheck PC']);
    if (how !== 'closed') await eventually('it to be over there', async () => helperJobs().length === 0 && !mac.isAwake());
    // The one here alone.
    expect(await beating(notes)).toBe(1);
    notes.letGo('typecheck');
    await inState(pc, id, 'review');
    expect(await isBeating(notes)).toBe(false);
    expect(ran()).toEqual(['typecheck Mac', 'typecheck PC', 'boundaries PC', 'test PC']);
    expect(pc.app.store.read.runningGateRuns()).toEqual([]);
    expect(pc.app.store.read.openRemoteJobs()).toEqual([]);
  });

  it('is not replaced while only this app restarts: its run stays open and its result counts', async () => {
    const { pc, mac, project, notes, ran } = await startCheckers();
    notes.hold('boundaries');
    const { id } = submit(pc, project);
    await eventually('the second gate to run there', async () => notes.beats('boundaries') > 0);
    const [open] = pc.app.store.read.runningGateRuns();
    await pc.restart();
    await connected(pc, mac);
    await sleep(300);
    expect(pc.app.store.read.runningGateRuns().map(run => run.id)).toEqual([open!.id]);
    notes.letGo('boundaries');
    await inState(pc, id, 'review');
    expect(ran()).toEqual(['typecheck Mac', 'boundaries Mac', 'test PC']);
    expect(pc.app.store.read.gateRun(open!.id)).toMatchObject({ gate: 'boundaries', status: 'passed' });
    expect(runsOf(pc, id).filter(run => run.includes('there'))).toHaveLength(3);
  });

  it('that is gone for good after a restart of this app gets its run closed, and the check runs here', async () => {
    const { pc, mac, project, notes, ran } = await startCheckers({ options: { transfer: { graceMs: 1500 } } });
    notes.hold('typecheck');
    const { id } = submit(pc, project);
    await eventually('the gate to run there', async () => notes.beats() > 0);
    const [open] = pc.app.store.read.runningGateRuns();
    await pc.stop();
    await mac.stop();
    notes.letGo('typecheck');
    await pc.restart();
    expect(await eventually('the reason', async () => pc.app.store.read.task(id)!.wait[0])).toMatchObject({ code: 'machine_offline', text: expect.stringContaining('Checked on Mac, which is not connected right now') });
    expect(pc.app.store.read.gateRun(open!.id)?.status).toBe('running');
    await inState(pc, id, 'review');
    expect(pc.app.store.read.gateRun(open!.id)?.status).toBe('aborted');
    expect(ran()).toEqual(['typecheck Mac', 'typecheck PC', 'boundaries PC', 'test PC']);
  });
});

describe('work that may not run here yet', () => {
  it('goes on as soon as its helper takes checks, and runs nothing here', async () => {
    const { pc, mac, project, pcId, macId, ran } = await startCheckers({ lending: null });
    const { id } = submit(pc, project, {}, { maker: macId, machineId: macId });
    expect(await eventually('a reason', async () => pc.app.store.read.task(id)!.wait[0])).toMatchObject({ code: 'machine_offline', text: 'Made on Mac and not approved yet, so its checks run there. It takes no checks of this project now' });
    await sleep(300);
    await lend(mac, pcId);
    await inState(pc, id, 'review');
    expect(ran()).toEqual(['typecheck Mac', 'boundaries Mac', 'test Mac']);
    expect(pc.app.store.read.task(id)!.wait).toEqual([]);
  });

  it('goes to a third computer only when that one allows it', async () => {
    const { pc, project, macId } = await startCheckers({ lending: null });
    const other = await startSharer('Other');
    await pair(pc, other);
    const otherId = await other.id();
    await share(pc, [{ id: macId }, { id: otherId }], project.id);
    const pcId = await pc.id();
    await eventually('it to know the project', async () => other.app.store.read.projectCopies(pcId).length === 1);
    await lend(other, pcId);
    const { id } = submit(pc, project, {}, { maker: macId, machineId: macId });
    await eventually('a reason', async () => pc.app.store.read.task(id)!.wait[0]);
    await sleep(300);
    expect(pc.app.store.read.gateRuns({ taskId: id })).toEqual([]);
    await lend(other, pcId, { foreign: true });
    await inState(pc, id, 'review');
    expect(new Set(pc.app.store.read.gateRuns({ taskId: id }).map(run => run.machineId))).toEqual(new Set([otherId]));
  });
});

/** A main whose helper says whatever it likes. */
const startMain = async () => {
  const pc = await startSharer('PC', { transfer: { graceMs: 1000 } });
  const notes = createNotes(pc);
  const project = await newProject(pc, notes.files());
  const raw = await pairRaw(pc, 'Raw');
  await share(pc, [{ id: raw.id }], project.id);
  raw.say({ t: 'offer', mode: 'checks', reports: false, roles: [], slots: 2, full: false, foreign: false, free: 2, lendsToOthers: false, accounts: [] });
  await eventually('the offer', async () => pc.app.store.read.machine(raw.id)?.offer?.mode === 'checks');
  /** Takes the next job as far as its gates. */
  const accept = async (nth: number) => {
    const job = await eventually('an offer', async () => raw.heard.filter(message => message.t === 'job.offer')[nth]);
    const talk = speaker(raw, job.jobId, job.epoch);
    const heard = <T extends string>(t: T) => eventually(t, async () => raw.heard.find(message => message.t === t && 'jobId' in message && message.jobId === job.jobId));
    talk.say('job.accepted');
    await heard('sync.want');
    talk.say('sync.have', { have: [] });
    await heard('pack.end');
    talk.say('sync.ready');
    return { jobId: job.jobId, epoch: job.epoch, ...talk, asked: await heard('check.run') };
  };
  return { pc, notes, project, raw, accept };
};
const passed = { status: 'passed', exitCode: 0, tail: '' };
const running = { status: 'running', exitCode: null, tail: '' };

describe('what a helper says', () => {
  it('is waited for when it vanishes without a word, with the reason on the board, and then its check runs here once', async () => {
    const { pc, notes, project, raw, accept } = await startMain();
    const { id } = submit(pc, project);
    const { say } = await accept(0);
    say('check.gate', { gate: 'typecheck', ...running });
    say('check.gate', { gate: 'typecheck', ...passed });
    say('check.gate', { gate: 'boundaries', ...running });
    await eventually('the second gate', async () => runsOf(pc, id).includes('verify boundaries running there'));
    raw.end();
    const wait = await eventually('the reason', async () => pc.app.store.read.task(id)!.wait[0]);
    expect(wait).toMatchObject({ code: 'machine_offline', machineId: raw.id, until: expect.any(Number) });
    // Until then it may still be at work there.
    expect(notes.ran(pc)).toEqual([]);
    await inState(pc, id, 'review');
    expect(notes.ran(pc)).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);
    expect(runsOf(pc, id)).toContain('verify boundaries aborted there');
    expect(pc.app.store.read.task(id)!.wait).toEqual([]);
  });

  it('is taken only as it can be, once for each gate, and stored without its secrets', async () => {
    const { pc, project, raw, accept } = await startMain();
    const { id } = submit(pc, project);
    const { say } = await accept(0);
    const secret = `sk-ant-api03-${'a1B2'.repeat(20)}`;
    say('check.gate', { gate: 'typecheck', ...running });
    say('check.gate', { gate: 'typecheck', ...passed, exitCode: 1 });
    // The main takes its own time.
    say('check.gate', { gate: 'typecheck', ...passed, endedAt: Date.now() + 1e9 });
    say('check.gate', { gate: 'invented', ...running });
    const text = Buffer.from(`Key ${secret} is set\n`);
    for (const piece of [text.subarray(0, 30), text.subarray(30)]) say('check.log', { gate: 'typecheck', bytes: piece.length, isLast: true }, piece);
    say('check.gate', { gate: 'typecheck', status: 'failed', exitCode: 1, tail: text.toString() });
    say('check.gate', { gate: 'typecheck', ...running });
    say('check.gate', { gate: 'typecheck', ...passed });
    say('check.done', { failure: null });
    await inState(pc, id, 'ready');
    expect(errorsOf(raw)).toEqual(['invalid', 'invalid', 'forbidden', 'forbidden', 'forbidden']);
    const run = pc.app.store.read.gateRuns({ taskId: id }).find(({ gate }) => gate === 'typecheck')!;
    expect(run).toMatchObject({ status: 'failed', machineId: raw.id });
    expect(run.endedAt).toBeLessThanOrEqual(Date.now());
    expect(readFileSync(run.logPath, 'utf8')).toContain('Key [redacted] is set');
    expect(pc.app.store.read.pendingMessages(project.id, `task:${id}`)[0]?.body).toContain('Key [redacted] is set');
    expect(everythingStored(pc)).not.toContain(secret);
  });

  it('counts only for the gates, the commit and the connection that were asked', async () => {
    const { pc, notes, project, raw, accept } = await startMain();
    const stranger = await pairRaw(pc, 'Stranger');
    const { id, headSha, branch } = submit(pc, project);
    const first = await accept(0);
    expect(first.asked).toMatchObject({ sha: headSha, base: project.base, gates: ['typecheck', 'boundaries'] });
    // Nobody asked for this one, and none has begun.
    first.say('check.gate', { gate: 'test', ...running });
    first.say('check.gate', { gate: 'typecheck', ...passed });
    first.say('check.log', { gate: 'typecheck', bytes: 1, isLast: true }, Buffer.from('x'));
    await eventually('three refusals', async () => errorsOf(raw).length === 3);
    expect(errorsOf(raw)).toEqual(['forbidden', 'forbidden', 'forbidden']);
    // The job of somebody else.
    speaker(stranger, first.jobId, first.epoch).say('check.gate', { gate: 'typecheck', ...running });
    await stranger.hears('job.gone');
    expect(runsOf(pc, id)).toEqual(['verify checkout and setup running there']);

    // Another commit is submitted in the meantime.
    pc.app.store.tx(w => {
      const at = Date.now();
      w.createAccount({ id: 'acc', alias: 'A', provider: 'claude', auth: 'subscription', homeDir: pc.dataDir, sandbox: 'ready', createdAt: at });
      w.createSession({ id: 'session', projectId: project.id, taskId: id, role: w.task(id)!.role, accountId: 'acc', title: 'x', createdAt: at });
    });
    await pc.browser.call('interruptSession', { params: { id: 'session' } });
    await raw.hears('job.cancel');
    const newer = gitIn(project.root, ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit-tree', '-m', 'newer', '-p', headSha, `${headSha}^{tree}`]);
    gitIn(project.root, ['update-ref', `refs/heads/${branch}`, newer]);
    pc.app.store.tx(w => {
      const at = Date.now();
      step(w, id, { t: 'gates_failed' }, at);
      step(w, id, { t: 'dispatched' }, at);
      step(w, id, { t: 'submitted' }, at, { patch: { headSha: newer } });
      for (const hold of w.activeHolds({ taskId: id }, at)) releaseHold(w, hold.id, 'owner', at);
    });
    const second = await accept(1);
    expect(second.asked).toMatchObject({ sha: newer });
    const gone = () => raw.heard.filter(message => message.t === 'job.gone' && message.jobId === first.jobId).length;
    for (const gate of ['typecheck', 'boundaries']) {
      first.say('check.gate', { gate, ...running });
      first.say('check.gate', { gate, ...passed });
    }
    await eventually('the answers', async () => gone() === 4);
    expect(pc.app.store.read.gateRuns({ taskId: id }).filter(({ status }) => status === 'passed')).toEqual([]);

    // Unlinked in the middle: what it has said is no longer completed, and all of it runs here.
    second.say('check.gate', { gate: 'typecheck', ...running });
    await eventually('the gate', async () => runsOf(pc, id).includes('verify typecheck running there'));
    await pc.browser.call('unlinkMachine', { params: { id: raw.id } });
    second.say('check.gate', { gate: 'typecheck', ...passed });
    await inState(pc, id, 'review');
    expect(notes.ran(pc)).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);
    expect(runsOf(pc, id)).toContain('verify typecheck aborted there');
    expect(runsOf(pc, id)).not.toContain('verify typecheck passed there');
  });
});
