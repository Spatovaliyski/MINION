import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { waitFor } from '../testing/bench.ts';
import { begin, confirm, createTask, fill, handoverIs, handoverOn, mainOn, move, PICTURE, placeOn, stagingOn, startPair, write } from './testing/handover-bench.ts';
import { connected, eventually, everythingStored, stopComputers, type Computer } from './testing/link-bench.ts';
import { commitIn, gitIn, newProject, write as writeIn } from './testing/share-bench.ts';
import { accountOn, hang, submitted, workOn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 90_000 });
afterEach(stopComputers);

const transcript = (computer: Computer, projectId: Id) =>
  computer.app.store.read
    .events(0, 10_000)
    .filter(event => event.projectId === projectId && ['message.created', 'turn.started', 'turn.text', 'turn.tool'].includes(event.type))
    .map(({ type, sessionId, at, payload }) => ({
      type,
      sessionId,
      at,
      text: type === 'message.created' ? payload.message.body : type === 'turn.text' ? payload.text : type === 'turn.tool' ? payload.name : '',
    }));
const boardOf = (computer: Computer, projectId: Id) =>
  computer.app.store.read.tasks({ projectId }).map(({ id, title, state, brief, branch, baseSha, headSha, dependsOn, submission }) => ({ id, title, state, brief, branch, baseSha, headSha, dependsOn, submission }));

describe('a project that moves to another computer', () => {
  it('takes along the board, the chats and the history, and goes on there once the owner has looked at it', async () => {
    const { pc, mac } = await startPair();
    const { project, landed, waits, later } = await fill(pc);
    const { id: projectId } = project;
    const params = { id: projectId };
    pc.app.store.tx(w => {
      w.createAccount({ id: 'hidden', alias: 'Hidden one', provider: 'codex', auth: 'subscription', homeDir: path.join(pc.dataDir, 'hidden'), sandbox: 'not_applicable', createdAt: 1 });
      w.updateAccount('hidden', { status: 'ready', identity: 'secret@example.com' });
    });
    const other = await newProject(pc, { 'private.txt': 'Only for the PC' }, 'other');
    const own = await newProject(mac, {}, 'own');
    const before = { board: boardOf(pc, projectId), transcript: transcript(pc, projectId), accounts: mac.app.store.read.accounts() };

    const { id } = await begin(pc, mac, projectId);
    await handoverIs(pc, projectId, 'done');
    await handoverIs(mac, projectId, 'done');

    // Everything of it is here.
    expect(boardOf(mac, projectId)).toEqual(before.board);
    expect(before.board.map(({ state }) => state).toSorted()).toEqual(['merged', 'ready', 'review']);
    expect(transcript(mac, projectId)).toEqual(before.transcript);
    expect(before.transcript.length).toBeGreaterThan(6);
    const { read } = mac.app.store;
    expect(read.notes(projectId).map(({ text }) => text)).toEqual(['The sky is blue']);
    expect(read.project(projectId)).toMatchObject({ name: 'repo', rules: 'Be kind', agentTodos: false, mainState: 'arrived', mainMachineId: await pc.id(), mainEpoch: 2, approvalMode: 'ask', mergePolicy: 'manual', copyFiles: [] });
    expect(read.role(projectId, 'developer')?.bindings).toMatchObject([{ accountId: accountOn(mac) }]);
    const root = read.project(projectId)!.rootPath;
    expect(gitIn(root, ['log', '--format=%H %s', 'main'])).toBe(gitIn(project.root, ['log', '--format=%H %s', 'main']));
    expect(gitIn(root, ['status', '--porcelain'])).toBe('');
    expect(readFileSync(path.join(root, 'landed.txt'), 'utf8')).toBe('one');
    const branch = read.task(waits)!.branch!;
    expect(gitIn(root, ['rev-parse', branch])).toBe(gitIn(project.root, ['rev-parse', branch]));
    // The picture under a new id, and the log under that of its new run.
    const picture = read.events(0, 10_000).flatMap(({ type, payload }) => (type === 'message.created' ? (payload.message.pictures ?? []) : []))[0]!;
    expect(pc.app.store.read.picture(picture.id)).toBeNull();
    expect(readFileSync(path.join(mac.dataDir, 'pictures', picture.id)).toString('base64')).toBe(PICTURE);
    const run = read.gateRuns({ taskId: waits }).find(({ gate }) => gate === 'check');
    expect((await mac.browser.call('gateRunLog', { params: { id: run!.id }, query: { tail: 10 } })).lines.join()).toContain('all fine');

    // And nothing else.
    expect(read.accounts().filter(({ removedAt }) => removedAt === null)).toEqual(before.accounts);
    expect(read.project(other.id)).toBeNull();
    expect(read.project(own.id)).toMatchObject({ mainState: 'here', mainEpoch: 1 });
    for (const secret of ['Only for the PC', 'secret@example.com', 'Hidden one', `${pc.dataDir}`.replaceAll('\\', '\\\\')]) expect(everythingStored(mac)).not.toContain(secret);
    expect(read.pendingApprovals({ projectId })).toEqual([]);
    expect(read.projectHelpers(projectId)).toEqual([]);
    expect(read.machine(await pc.id())!.lending.mode).toBe('off');
    await eventually('the folders of the move to be gone', async () => stagingOn(mac).length === 0 && stagingOn(pc).length === 0);

    // Nothing runs before the owner has looked at it.
    await sleep(500);
    expect(mac.fakes.claude.turns).toEqual([]);
    const review = await mac.browser.call('reviewHandover', { params: { id } });
    expect(review).toMatchObject({ name: 'repo', rootPath: root, rules: 'Be kind', before: { mergePolicy: 'manual', approvalMode: 'ask' }, missingAccounts: [] });
    expect(review.config?.gates).toMatchObject([{ name: 'check', run: 'node check.cjs' }]);
    expect((await handoverOn(mac, projectId))?.needsConfirmation).toBe(true);
    expect((await mac.browser.ask('taskAction', { params: { id: waits }, body: { action: 'approve_merge', headSha: read.task(waits)!.headSha! } })).json.error.code).toBe('rule_broken');

    // From here on it is a project of the Mac: the last check and the merge happen there.
    mac.scripts.push(workOn('Later', write('later.txt', 'three'), submitted));
    await confirm(mac, projectId);
    expect((await handoverOn(mac, projectId))?.needsConfirmation).toBe(false);
    await eventually('the request for the merge', async () => read.pendingApprovals({ taskId: waits }).length === 1);
    await mac.browser.call('taskAction', { params: { id: waits }, body: { action: 'approve_merge', headSha: read.task(waits)!.headSha! } });
    await eventually('the merge', async () => read.task(waits)?.state === 'merged');
    expect(readFileSync(path.join(root, 'waits.txt'), 'utf8')).toBe('two');
    await eventually('the next task', async () => read.task(later)?.state === 'review');

    // The PC has a copy to read, as it was.
    expect(mainOn(pc, projectId)).toBe('elsewhere');
    expect(boardOf(pc, projectId)).toEqual(before.board);
    expect(existsSync(path.join(project.root, 'waits.txt'))).toBe(false);
    for (const [name, input] of [
      ['createTask', { params, body: { title: 'T', brief: 'B', acceptance: 'A', role: 'developer' } }],
      ['taskAction', { params: { id: waits }, body: { action: 'approve_merge', headSha: before.board.find(task => task.id === waits)!.headSha } }],
      ['proposeHandover', { params, body: { machineId: await mac.id() } }],
      ['saveRules', { params, body: { rules: 'x' } }],
    ] as const) expect([name, (await pc.browser.ask(name, input as never)).json.error?.code]).toEqual([name, 'rule_broken']);
    expect(pc.app.store.read.task(landed)?.state).toBe('merged');
  });

  it('waits for what runs, or for its pause, and starts nothing new', async () => {
    const { pc, mac } = await startPair();
    const { project } = await fill(pc);
    const { id: projectId } = project;
    pc.scripts.push(workOn('Finishes', { type: 'delay', ms: 1500 }, write('finished.txt', 'x'), submitted), workOn('Paused', write('half.txt', 'half'), ...hang), workOn('Too late', submitted));
    const finishes = await createTask(pc, projectId, 'Finishes');
    const paused = await createTask(pc, projectId, 'Paused');
    const { read } = pc.app.store;
    await eventually('both to work', async () => read.runningTurns({ projectId }).length === 2 && pc.fakes.claude.turns.some(({ script }) => script === 'Paused'));
    const half = () => path.join(read.task(paused)!.worktree!, 'half.txt');
    await eventually('a file', async () => existsSync(half()));

    await begin(pc, mac, projectId);
    await handoverIs(pc, projectId, 'draining');
    const late = await createTask(pc, projectId, 'Too late');
    await eventually('the one that may finish', async () => read.task(finishes)?.state !== 'running');
    expect(mainOn(pc, projectId)).toBe('moving');
    expect(mainOn(mac, projectId)).toBeNull();
    const session = read.openTaskSession(paused)!.id;
    await pc.browser.call('interruptSession', { params: { id: session } });
    await handoverIs(mac, projectId, 'done');

    const there = mac.app.store.read;
    expect(there.task(late)).toMatchObject({ state: 'ready', title: 'Too late' });
    expect(pc.fakes.claude.turns.some(({ script }) => script === 'Too late')).toBe(false);
    // What was finished is there, and so is what an agent had not committed yet.
    const root = there.project(projectId)!.rootPath;
    expect(gitIn(root, ['show', `${there.task(finishes)!.branch}:finished.txt`])).toBe('x');
    expect(gitIn(root, ['show', `${there.task(paused)!.branch}:half.txt`])).toBe('half');
    // Its pause is there as well, for the owner to end.
    expect(there.activeHolds({ taskId: paused }, Date.now())).toMatchObject([{ kind: 'owner_paused' }]);
    expect(there.activeHolds({ taskId: paused }, Date.now())).toHaveLength(1);
  });

  it('goes back the same way, into the folder that it came from', async () => {
    const { pc, mac } = await startPair();
    const { project, waits } = await fill(pc);
    const { id: projectId, root: given } = project;
    const { rootPath: root } = pc.app.store.read.project(projectId)!;
    await move(pc, mac, projectId);
    await confirm(mac, projectId);
    await mac.browser.call('createNote', { body: { projectId, text: 'Written on the Mac' } });
    const there = mac.app.store.read.project(projectId)!.rootPath;
    const newer = commitIn(there, { 'mac.txt': 'x' }, 'made on the Mac');

    await begin(mac, pc, projectId, given);
    await handoverIs(mac, projectId, 'done');
    await eventually('the PC to have it', async () => mainOn(pc, projectId) === 'arrived');
    const { read } = pc.app.store;
    expect(read.project(projectId)).toMatchObject({ rootPath: root, mainEpoch: 3, mainMachineId: await mac.id() });
    expect(gitIn(root, ['rev-parse', 'main'])).toBe(newer);
    expect(readFileSync(path.join(root, 'mac.txt'), 'utf8')).toBe('x');
    expect(read.notes(projectId).map(({ text }) => text).toSorted()).toEqual(['The sky is blue', 'Written on the Mac']);
    expect(read.task(waits)).toMatchObject({ state: 'review', worktree: null });
    await confirm(pc, projectId);
    expect(mainOn(mac, projectId)).toBe('elsewhere');
    expect(mainOn(pc, projectId)).toBe('here');
  });

  it('takes a clone without changes of its own, and no other folder', async () => {
    const { pc, mac } = await startPair();
    const project = await newProject(pc);
    const { id: projectId } = project;
    const clone = placeOn(mac, 'clone');
    gitIn(path.dirname(clone), ['clone', '-q', project.root, clone]);
    const base = commitIn(project.root, { 'newer.txt': 'x' });
    const own = await newProject(mac, {}, 'own');

    await pc.browser.call('proposeHandover', { params: { id: projectId }, body: { machineId: await mac.id() } });
    const { id } = await handoverIs(mac, projectId, 'proposed');
    const accept = async (rootPath: string): Promise<string | undefined> => (await mac.browser.ask('acceptHandover', { params: { id }, body: { rootPath } })).json.error?.code;
    expect(await accept('relative')).toBe('invalid');
    expect(await accept(path.join(mac.dataDir, 'worktrees'))).toBe('rule_broken');
    expect(await accept(own.root)).toBe('rule_broken');
    writeIn(placeOn(mac, 'full'), { 'a.txt': 'x' });
    expect(await accept(placeOn(mac, 'full'))).toBe('rule_broken');
    writeIn(clone, { 'README.md': 'changed' });
    expect(await accept(clone)).toBe('rule_broken');
    gitIn(clone, ['checkout', '--', '.']);
    expect(await accept(clone)).toBeUndefined();
    await handoverIs(mac, projectId, 'done');
    expect(gitIn(clone, ['rev-parse', 'HEAD'])).toBe(base);
    expect(existsSync(path.join(clone, 'newer.txt'))).toBe(true);
  });

  it('stays where it was when the folder has commits of its own, and leaves those alone', async () => {
    const { pc, mac } = await startPair();
    const project = await newProject(pc);
    const clone = placeOn(mac, 'clone');
    gitIn(path.dirname(clone), ['clone', '-q', project.root, clone]);
    const own = commitIn(clone, { 'own.txt': 'x' });
    await begin(pc, mac, project.id, clone);
    await expect(handoverIs(pc, project.id, 'done')).rejects.toThrow('folder');
    expect(mainOn(pc, project.id)).toBe('here');
    expect(mainOn(mac, project.id)).toBeNull();
    expect(gitIn(clone, ['rev-parse', 'main'])).toBe(own);
  });

  it('is refused, stopped and runs out of time without a trace', async () => {
    const { pc, mac } = await startPair();
    const { project } = await fill(pc);
    const { id: projectId } = project;
    const body = { machineId: await mac.id() };
    const ask = () => pc.browser.call('proposeHandover', { params: { id: projectId }, body });
    await ask();
    expect((await pc.browser.ask('proposeHandover', { params: { id: projectId }, body })).json.error.code).toBe('conflict');
    const { id } = await handoverIs(mac, projectId, 'proposed');
    await mac.browser.call('cancelHandover', { params: { id } });
    expect(await handoverIs(pc, projectId, 'cancelled')).toMatchObject({ problem: 'refused', direction: 'out' });
    expect((await pc.browser.ask('cancelHandover', { params: { id } })).json.error.code).toBe('conflict');

    await ask();
    await handoverIs(mac, projectId, 'proposed');
    pc.clock.offset += 11 * 60_000;
    expect(await handoverIs(pc, projectId, 'cancelled')).toMatchObject({ problem: 'expired' });
    await eventually('the Mac to hear it', async () => (await handoverOn(mac, projectId))?.state === 'cancelled');

    // While work still ends, either side can stop it.
    pc.scripts.push(workOn('Goes on', ...hang));
    await createTask(pc, projectId, 'Goes on');
    await eventually('it to work', async () => pc.app.store.read.runningTurns({ projectId }).length === 1);
    await begin(pc, mac, projectId);
    await handoverIs(pc, projectId, 'draining');
    expect(mainOn(pc, projectId)).toBe('moving');
    // What is stopped is the move, and not the work.
    const { handovers } = await mac.browser.call('listHandovers');
    await mac.browser.call('cancelHandover', { params: { id: handovers[0]!.id } });
    expect(await handoverIs(pc, projectId, 'cancelled')).toMatchObject({ problem: 'stopped' });
    expect(mainOn(pc, projectId)).toBe('here');
    expect(pc.app.store.read.runningTurns({ projectId })).toHaveLength(1);
    expect(existsSync(placeOn(mac))).toBe(false);
    expect([stagingOn(mac), stagingOn(pc)]).toEqual([[], []]);
    expect((await pc.browser.call('listHandovers')).handovers).toHaveLength(1);
  });

  it('can be taken out of the app where it is only a copy, and comes back as one', async () => {
    const { pc, mac } = await startPair();
    const { project } = await fill(pc);
    const { id: projectId, root: given } = project;
    const { rootPath: root } = pc.app.store.read.project(projectId)!;
    await move(pc, mac, projectId);
    await pc.browser.call('removeProject', { params: { id: projectId } });
    expect((await pc.browser.call('listProjects')).projects).toEqual([]);
    expect(mainOn(mac, projectId)).toBe('arrived');
    await pc.browser.call('addProject', { body: { rootPath: given } });
    expect(mainOn(pc, projectId)).toBe('elsewhere');
    await connected(pc, mac);
  });
});

describe('changes of the owner while a project goes over', () => {
  it('are refused from the moment in which it is copied', async () => {
    const { pc, mac } = await startPair();
    const { project, later } = await fill(pc);
    const { id: projectId } = project;
    const answers: string[] = [];
    const off = pc.app.store.subscribe(events => {
      for (const { type, payload } of events) {
        if (type !== 'handover.updated' || answers.length > 0 || payload.handover.state !== 'copying') continue;
        answers.push('asked');
        void pc.browser.ask('updateTask', { params: { id: later }, body: { priority: 3 } }).then(answer => answers.push(answer.json.error?.code));
      }
    });
    await move(pc, mac, projectId);
    off();
    await waitFor('the answer', () => answers.length === 2);
    expect(answers[1]).toBe('rule_broken');
    expect(pc.app.store.read.task(later)!.priority).toBe(mac.app.store.read.task(later)!.priority);
  });
});
