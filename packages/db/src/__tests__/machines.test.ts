import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  accountKeyText,
  DEFAULT_LENDING,
  noteSchema,
  projectViewSchema,
  taskViewSchema,
  type Lending,
  type NewHandover,
  type NewMachine,
  type NewRemoteJob,
  type Offer,
  type OfferedAccount,
  type Store,
} from '@orc/contracts';
import { codeOf, move, newNote, newProject, newSession, newTask, NOW, say, seeded, SHA, SHA2, startTurn } from './fixture.ts';

const newMachine = (id: string, more: Partial<NewMachine> = {}): NewMachine => ({
  id,
  name: id,
  pin: `pin-${id}`,
  publicKey: `key-${id}`,
  addresses: [`${id}.local`],
  system: 'macos',
  version: '1.0',
  pairedAt: NOW,
  ...more,
});
const offer = (more: Partial<Offer> = {}): Offer => ({ mode: 'custom', reports: true, roles: ['coder'], slots: 2, full: false, foreign: false, free: 2, lendsToOthers: false, ...more });
const job = (id: string, more: Partial<NewRemoteJob> = {}): NewRemoteJob => ({ machineId: 'm1', id, direction: 'out', projectId: 'p1', taskId: 't1', kind: 'change', epoch: 1, createdAt: NOW, ...more });
const offered = (identity: string, more: Partial<OfferedAccount> = {}): OfferedAccount => ({
  accountKey: createHash('sha256').update(accountKeyText({ provider: 'claude', auth: 'subscription', identity })!).digest('hex'),
  provider: 'claude',
  auth: 'subscription',
  signedIn: true,
  canWrite: true,
  sandbox: 'ready',
  limitedUntil: null,
  models: [],
  readings: [],
  ...more,
});
/** With as many linked computers as named. */
const linked = (...ids: string[]): Store => {
  const store = seeded();
  store.tx(w => {
    for (const id of ids) w.pairMachine(newMachine(id));
    w.createTask(newTask('t1'));
  });
  return store;
};

describe('linked computers', () => {
  it('fill up an account with their work here as the work of this one does', () => {
    const store = linked('m1');
    const running = () => store.read.schedulerInput(NOW, { leadSlots: 1, workerSlots: 1, resourceBlock: null }).accounts.get('a1')!.running;
    expect(running()).toBe(0);
    store.tx(w => {
      w.createRemoteJob(job('theirs', { direction: 'in', projectId: 'theirs', accountId: 'a1' }));
      w.createRemoteJob(job('check', { direction: 'in', projectId: 'theirs', taskId: null, kind: 'check' }));
      for (const id of ['theirs', 'check']) w.updateRemoteJob('m1', id, { state: 'running' });
    });
    expect(running()).toBe(1);
    store.tx(w => w.endRemoteJob('m1', 'theirs', 'done', NOW));
    expect(running()).toBe(0);
  });

  it('lends nothing at first, and keeps what was chosen for each alone', () => {
    const store = linked('m1', 'm2', 'm3', 'm4');
    expect(store.read.machines().map(machine => [machine.id, machine.lending, machine.offer])).toEqual(['m1', 'm2', 'm3', 'm4'].map(id => [id, DEFAULT_LENDING, null]));
    const lending: Lending = { mode: 'custom', reports: true, roles: ['coder'], full: true, foreign: true, accounts: ['a1'] };
    store.tx(w => {
      w.updateMachine('m2', { lending, offer: offer(), lastSeenAt: NOW + 1 });
      w.updateMachine('m2', { name: 'Mac' });
    });
    expect(store.read.machine('m2')).toEqual({ ...newMachine('m2'), name: 'Mac', lending, offer: offer(), lastSeenAt: NOW + 1, revokedAt: null, revokedWhy: null });
    expect(store.read.machine('m1')?.lending).toEqual(DEFAULT_LENDING);
    expect(store.read.machineByPin('pin-m2')?.id).toBe('m2');
    expect(store.read.machineByPin('m2')).toBeNull();
    expect(codeOf(() => store.tx(w => w.pairMachine(newMachine('m2'))))).toBe('conflict');
    expect(codeOf(() => store.tx(w => w.pairMachine(newMachine('m9', { pin: 'pin-m1' }))))).toBe('conflict');
  });

  it('takes everything back when it is unlinked, and only its name comes back with a new pairing', () => {
    const store = linked('m1', 'm2');
    store.tx(w => {
      w.updateMachine('m1', { lending: { ...DEFAULT_LENDING, mode: 'checks', accounts: ['a1'] }, offer: offer() });
      w.setProjectHelpers('p1', ['m1', 'm2'].map(machineId => ({ machineId, sendIgnoredFiles: true })), NOW);
      w.saveMachineAccounts('m1', [offered('me')]);
      w.addForget({ machineId: 'm1', projectId: 'p1', taskId: 't1', epoch: 1, why: null, createdAt: NOW });
      w.createRemoteJob(job('out'));
      w.createRemoteJob(job('in', { direction: 'in', projectId: 'theirs', taskId: null, kind: 'check' }));
      w.createRemoteJob(job('other', { machineId: 'm2', kind: 'check' }));
    });
    expect(store.tx(w => w.revokeMachine('m1', 'key_copied', NOW + 1))).toBe(true);
    expect(store.tx(w => w.revokeMachine('m1', 'unlinked', NOW + 2))).toBe(false);
    const { read } = store;
    expect(read.machine('m1')).toMatchObject({ name: 'm1', lending: DEFAULT_LENDING, offer: null, revokedAt: NOW + 1, revokedWhy: 'key_copied' });
    expect(read.machineByPin('pin-m1')).toBeNull();
    expect(read.machines().map(({ id }) => id)).toEqual(['m2', 'm1']);
    expect([read.machineAccounts('m1'), read.forgets('m1'), read.sharedProjects('m1')]).toEqual([[], [], []]);
    expect(read.projectHelpers('p1')).toEqual([{ machineId: 'm2', sendIgnoredFiles: true }]);
    expect([read.remoteJob('m1', 'out')?.state, read.remoteJob('m1', 'in')?.state]).toEqual(['lost', 'cancelled']);
    expect(read.openRemoteJobs().map(({ id }) => id)).toEqual(['other']);

    // What was on its way when it was unlinked changes nothing any more.
    for (const late of [
      () => store.tx(w => w.updateMachine('m1', { offer: offer() })),
      () => store.tx(w => w.saveMachineAccounts('m1', [offered('me')])),
      () => store.tx(w => w.createRemoteJob(job('late'))),
      () => store.tx(w => w.setProjectHelpers('p1', [{ machineId: 'm1', sendIgnoredFiles: false }], NOW)),
    ]) expect(codeOf(late)).toBe('rule_broken');

    // A key that somebody may have copied never counts again. That of a computer that was only unlinked does.
    expect(codeOf(() => store.tx(w => w.pairMachine(newMachine('m1', { name: 'Again' }))))).toBe('rule_broken');
    expect(read.machine('m1')).toMatchObject({ name: 'm1', revokedAt: NOW + 1, revokedWhy: 'key_copied' });
    store.tx(w => {
      w.updateMachine('m2', { lending: { ...DEFAULT_LENDING, mode: 'checks' }, offer: offer() });
      w.revokeMachine('m2', 'unlinked', NOW + 3);
      w.pairMachine(newMachine('m2', { name: 'Again', pairedAt: NOW + 5 }));
    });
    expect(read.machine('m2')).toMatchObject({ name: 'Again', lending: DEFAULT_LENDING, offer: null, revokedAt: null, revokedWhy: null });
    expect(read.sharedProjects('m2')).toEqual([]);
  });

  it('replaces the accounts of one helper as a whole', () => {
    const store = linked('m1', 'm2');
    store.tx(w => {
      w.saveMachineAccounts('m1', [offered('one'), offered('two')]);
      w.saveMachineAccounts('m2', [offered('one')]);
      w.saveMachineAccounts('m1', [offered('two', { signedIn: false, limitedUntil: NOW })]);
    });
    expect(store.read.machineAccounts('m1')).toEqual([{ machineId: 'm1', ...offered('two', { signedIn: false, limitedUntil: NOW }) }]);
    expect(store.read.machineAccounts('m2')).toHaveLength(1);
  });
});

describe('the helpers of a project', () => {
  it('sends no ignored files unless it is turned on for that project and helper', () => {
    const store = linked('m1', 'm2', 'm3');
    store.tx(w => {
      w.createProject(newProject('p2'));
      w.setProjectHelpers('p1', [{ machineId: 'm1', sendIgnoredFiles: true }, { machineId: 'm2', sendIgnoredFiles: false }, { machineId: 'm3', sendIgnoredFiles: false }], NOW);
      w.setProjectHelpers('p2', [{ machineId: 'm1', sendIgnoredFiles: false }], NOW);
      w.updateProject('p1', { helperGates: ['lint'] });
    });
    expect(projectViewSchema.parse(store.read.projectView('p1'))).toMatchObject({
      helpers: [{ machineId: 'm1', sendIgnoredFiles: true }, { machineId: 'm2', sendIgnoredFiles: false }, { machineId: 'm3', sendIgnoredFiles: false }],
      helperGates: ['lint'],
    });
    expect(store.read.projectHelpers('p2')).toEqual([{ machineId: 'm1', sendIgnoredFiles: false }]);
    expect(store.read.sharedProjects('m1')).toEqual(['p1', 'p2']);
    expect(store.read.project('p1')).not.toHaveProperty('helpers');
  });

  it('takes a helper that goes out of every choice, and keeps that of the project so that its tasks can say so', () => {
    const store = linked('m1', 'm2');
    const share = (...ids: string[]) => store.tx(w => w.setProjectHelpers('p1', ids.map(machineId => ({ machineId, sendIgnoredFiles: false })), NOW));
    const choose = (places: Record<string, string>) => store.tx(w => Object.entries(places).forEach(([id, runsOn]) => w.updateTask(id, { runsOn }, NOW)));
    const chosen = () => [store.read.project('p1')!.runsOn, ...['t1', 't2', 't3'].map(id => store.read.taskView(id)!.runsOn)];
    store.tx(w => {
      for (const id of ['t2', 't3']) w.createTask(newTask(id));
      w.updateProject('p1', { runsOn: 'helpers' });
    });
    share('m1', 'm2');
    choose({ t1: 'm1', t2: 'm2', t3: 'here' });
    expect(chosen()).toEqual(['helpers', 'm1', 'm2', 'here']);
    share('m2');
    expect(chosen()).toEqual(['helpers', undefined, 'm2', 'here']);
    store.tx(w => w.revokeMachine('m2', 'unlinked', NOW));
    expect(chosen()).toEqual(['helpers', undefined, undefined, 'here']);
    expect(projectViewSchema.parse(store.read.projectView('p1')).runsOn).toBe('helpers');
    store.tx(w => w.archiveProject('p1', NOW));
    expect(store.read.project('p1')!.runsOn).toBe('auto');
  });

  it('has every helper delete a project that another computer decides about now', () => {
    const store = linked('m1', 'm2');
    store.tx(w => w.setProjectHelpers('p1', ['m1', 'm2'].map(machineId => ({ machineId, sendIgnoredFiles: true })), NOW));
    store.tx(w => w.releaseHelpers('p1', 1, NOW));
    expect(store.read.projectHelpers('p1')).toEqual([]);
    for (const machineId of ['m1', 'm2']) expect(store.read.forgets(machineId)).toEqual([{ machineId, projectId: 'p1', taskId: null, epoch: 1, why: 'moved', createdAt: NOW }]);
  });

  it('has a helper delete what it no longer needs, until it says so', () => {
    const store = linked('m1', 'm2');
    const share = (...ids: string[]) => store.tx(w => w.setProjectHelpers('p1', ids.map(machineId => ({ machineId, sendIgnoredFiles: false })), NOW));
    share('m1', 'm2');
    share('m2');
    expect(store.read.forgets('m1')).toEqual([{ machineId: 'm1', projectId: 'p1', taskId: null, epoch: 1, why: 'unshared', createdAt: NOW }]);
    // Shared again before it was gone: it stays.
    share('m1', 'm2');
    expect(store.read.forgets('m1')).toEqual([]);

    store.tx(w => {
      w.setProjectMain('p1', { state: 'here', machineId: null, epoch: 3 });
      w.addForget({ machineId: 'm1', projectId: 'p1', taskId: 't1', epoch: 4, why: null, createdAt: NOW });
      w.archiveProject('p1', NOW + 1);
    });
    expect(store.read.projectHelpers('p1')).toEqual([]);
    expect(store.read.forgets('m1').map(({ taskId, why, epoch }) => [taskId, why, epoch])).toEqual([['t1', null, 4], [null, 'removed', 3]]);
    // An answer to an older request says nothing about this one.
    store.tx(w => w.confirmForget({ machineId: 'm1', projectId: 'p1', taskId: null, epoch: 2 }));
    expect(store.read.forgets('m1')).toHaveLength(2);
    store.tx(w => w.confirmForget({ machineId: 'm1', projectId: 'p1', taskId: null, epoch: 3 }));
    expect(store.read.forgets('m1').map(({ taskId }) => taskId)).toEqual(['t1']);
  });

  it('never goes back to an older main, and only the main shares', () => {
    const store = linked('m1');
    const main = (state: 'here' | 'elsewhere' | 'arrived', epoch: number) => store.tx(w => w.setProjectMain('p1', { state, machineId: state === 'here' ? null : 'm1', epoch }));
    main('elsewhere', 2);
    expect(projectViewSchema.parse(store.read.projectView('p1')).main).toEqual({ state: 'elsewhere', machineId: 'm1', epoch: 2 });
    expect(codeOf(() => main('here', 1))).toBe('rule_broken');
    expect(codeOf(() => store.tx(w => w.setProjectHelpers('p1', [], NOW)))).toBe('rule_broken');
    main('here', 3);
    expect(store.read.projectView('p1')?.main).toEqual({ state: 'here', machineId: null, epoch: 3 });
  });
});

describe('work on helpers', () => {
  it('remembers who made commits of a task, in order and for good', () => {
    const store = linked('m2', 'm1');
    store.tx(w => {
      w.addTaskMaker('t1', 'm2', NOW);
      w.addTaskMaker('t1', 'm1', NOW);
      w.addTaskMaker('t1', 'm2', NOW);
      w.updateTask('t1', { machineId: 'm1', runEpoch: 4 }, NOW);
    });
    expect(store.read.task('t1')).toMatchObject({ fromHelper: true, makers: ['m2', 'm1'], machineId: 'm1', runEpoch: 4 });
    store.tx(w => w.updateTask('t1', { machineId: null, fromHelper: false }, NOW));
    expect(store.read.task('t1')).toMatchObject({ fromHelper: false, makers: ['m2', 'm1'], machineId: null });
    const view = taskViewSchema.parse(store.read.taskView('t1'));
    expect(view.makers).toEqual(['m2', 'm1']);
    expect(view).not.toHaveProperty('machineId');
  });

  it('names the helper of a turn, a check and a request', () => {
    const store = linked('m1');
    store.tx(w => {
      w.createSession(newSession('s1', 't1'));
      w.startTurn({ id: 'u1', sessionId: 's1', prompt: 'Go', startedAt: NOW, messageIds: [], machineId: 'm1' });
      w.startGateRun({ id: 'g1', taskId: 't1', phase: 'verify', gate: 'test', sha: SHA, configHash: 'c', logPath: 'x', startedAt: NOW, machineId: 'm1' });
      w.createApproval({ id: 'ask', projectId: 'p1', turnId: 'u1', taskId: 't1', title: 'x', detail: { kind: 'tool', name: 'x', input: {} }, createdAt: NOW, machineId: 'm1' });
    });
    expect([store.read.turn('u1')?.machineId, store.read.gateRun('g1')?.machineId, store.read.approval('ask')?.machineId]).toEqual(['m1', 'm1', 'm1']);
  });

  it('keeps on which terms a job was accepted, and what a check was asked for', () => {
    const store = linked('m1');
    const terms = { role: 'backend', isFull: true, isForeign: true, accountId: 'a1' };
    const asked = { sha: SHA, configHash: 'c', gates: ['typecheck'] };
    store.tx(w => {
      w.createRemoteJob(job('lent', { direction: 'in', projectId: 'theirs', ...terms }));
      w.createRemoteJob(job('check', { kind: 'check', asked }));
    });
    expect(store.read.remoteJob('m1', 'lent')).toMatchObject({ ...terms, asked: null });
    expect(store.read.remoteJob('m1', 'check')).toMatchObject({ role: null, isFull: false, isForeign: false, accountId: null, asked });
  });

  it('gives a task to one helper at a time, and every job ends once', () => {
    const store = linked('m1', 'm2');
    store.tx(w => w.createRemoteJob(job('j1')));
    expect(codeOf(() => store.tx(w => w.createRemoteJob(job('j2', { machineId: 'm2', kind: 'report' }))))).toBe('conflict');
    // Checks of it can run elsewhere meanwhile, and another computer may use the same id.
    store.tx(w => w.createRemoteJob(job('j1', { machineId: 'm2', kind: 'check' })));
    store.tx(w => w.updateRemoteJob('m1', 'j1', { state: 'running', lastSeq: 5, sentSeq: 2, turnId: 'u1', leaseUntil: NOW + 1 }));
    expect(codeOf(() => store.tx(w => w.updateRemoteJob('m1', 'j1', { lastSeq: 4 })))).toBe('conflict');
    expect(store.read.remoteJob('m1', 'j1')).toMatchObject({ state: 'running', lastSeq: 5, sentSeq: 2, turnId: 'u1', leaseUntil: NOW + 1, endedAt: null });
    expect(store.read.remoteJob('m2', 'j1')).toMatchObject({ state: 'offered', lastSeq: 0 });
    expect(store.read.openRemoteJobs({ taskId: 't1', direction: 'out' }).map(({ machineId }) => machineId)).toEqual(['m1', 'm2']);
    expect(store.read.openRemoteJobs({ machineId: 'm2', projectId: 'p2' })).toEqual([]);

    expect(store.tx(w => w.endRemoteJob('m1', 'j1', 'lost', NOW + 2))).toBe(true);
    expect(store.tx(w => w.endRemoteJob('m1', 'j1', 'done', NOW + 3))).toBe(false);
    expect(codeOf(() => store.tx(w => w.updateRemoteJob('m1', 'j1', { lastSeq: 9 })))).toBe('conflict');
    expect(store.read.remoteJob('m1', 'j1')).toMatchObject({ state: 'lost', endedAt: NOW + 2, leaseUntil: null });
    store.tx(w => w.createRemoteJob(job('j3', { machineId: 'm2' })));
  });

  it('keeps the copies and conversations of other mains apart', () => {
    const store = linked('m1', 'm2');
    const copy = (machineId: string, name = 'Shop') => ({ machineId, projectId: 'same', name, mainEpoch: 1, roles: [{ name: 'coder', title: 'Coder' }], lastUsedAt: null });
    const lent = (machineId: string, sessionId: string, taskId: string) => ({ machineId, sessionId, projectId: 'same', taskId, accountId: 'a1', providerRef: `${machineId}-${sessionId}`, createdAt: NOW });
    store.tx(w => {
      w.saveProjectCopy(copy('m1'));
      w.saveProjectCopy(copy('m2'));
      w.saveProjectCopy({ ...copy('m1', 'New name'), lastUsedAt: NOW });
      for (const machineId of ['m1', 'm2']) for (const [session, task] of [['s1', 't1'], ['s2', 't2']] as const) w.saveLentSession(lent(machineId, session, task));
      w.saveLentSession({ ...lent('m1', 's1', 't1'), providerRef: 'newer' });
    });
    expect(store.read.projectCopies('m1')).toEqual([{ ...copy('m1', 'New name'), lastUsedAt: NOW }]);
    expect(store.read.projectCopies()).toHaveLength(2);
    expect([store.read.lentSession('m1', 's1')?.providerRef, store.read.lentSession('m2', 's1')?.providerRef]).toEqual(['newer', 'm2-s1']);
    store.tx(w => w.deleteLentSessions({ machineId: 'm2', projectId: 'same', taskId: 't1' }));
    expect([store.read.lentSession('m2', 's1'), store.read.lentSession('m2', 's2')?.taskId]).toEqual([null, 't2']);
    store.tx(w => w.deleteProjectCopy('m1', 'same'));
    expect([store.read.lentSession('m1', 's1'), store.read.projectCopies().map(({ machineId }) => machineId)]).toEqual([null, ['m2']]);
  });

  it('lets notes of helpers wait in their project, next to the proposals for all', () => {
    const store = linked('m1');
    const author = { by: 'agent', role: 'coder', projectId: 'p1', taskId: 't1' } as const;
    store.tx(w => {
      for (let i = 0; i < 50; i++) w.createNote(newNote(`n${i}`, { approved: false, author: { ...author, machineId: 'm1' } }));
    });
    expect(codeOf(() => store.tx(w => w.createNote(newNote('more', { approved: false, author: { ...author, machineId: 'm1' } }))))).toBe('rule_broken');
    store.tx(w => w.createNote(newNote('all', { projectId: null, approved: false, author })));
    store.tx(w => w.updateNote('n0', { approved: true }, NOW));
    expect(noteSchema.parse(store.read.note('n0'))).toMatchObject({ approved: true, projectId: 'p1', author: { machineId: 'm1' } });
  });
});

describe('a handover', () => {
  const handover = (id: string, more: Partial<NewHandover> = {}): NewHandover => ({ id, projectId: 'p9', projectName: 'Shop', direction: 'in', machineId: 'm1', epoch: 2, expiresAt: NOW + 1, createdAt: NOW, ...more });

  it('goes its steps only in order, one at a time for a project', () => {
    const store = linked('m1');
    const step = (state: 'accepted' | 'draining' | 'copying' | 'prepared' | 'released' | 'done' | 'cancelled') => store.tx(w => w.updateHandover('h1', { state }, NOW));
    store.tx(w => w.createHandover(handover('h1')));
    expect(codeOf(() => store.tx(w => w.createHandover(handover('h2'))))).toBe('conflict');
    expect(codeOf(() => step('released'))).toBe('illegal_transition');
    store.tx(w => w.updateHandover('h1', { state: 'accepted', rootPath: 'C:/shop', expiresAt: null }, NOW + 1));
    for (const state of ['draining', 'copying', 'prepared', 'released'] as const) step(state);
    // Given up for good: nobody can take that back.
    expect(codeOf(() => step('cancelled'))).toBe('illegal_transition');
    step('done');
    const review = { before: {}, missingAccounts: [] } as never;
    store.tx(w => w.updateHandover('h1', { review, confirmedAt: NOW + 9 }, NOW + 9));
    expect(store.read.handover('h1')).toEqual({ ...handover('h1'), state: 'done', problem: null, rootPath: 'C:/shop', digest: null, review, confirmedAt: NOW + 9, expiresAt: null, updatedAt: NOW + 9 });

    store.tx(w => w.createHandover(handover('h2', { createdAt: NOW + 10 })));
    expect(store.read.handovers({ projectId: 'p9' }).map(({ id }) => id)).toEqual(['h2', 'h1']);
    expect(store.read.handovers({ machineId: 'm1', open: true }).map(({ id }) => id)).toEqual(['h2']);
    expect(store.read.handovers({ open: false }).map(({ id }) => id)).toEqual(['h1']);
  });

  it('keeps every release as it was first saved, also two for one epoch', () => {
    const store = linked('m1');
    const release = (handoverId: string, epoch: number) => ({ projectId: 'p9', epoch, handoverId, digest: 'd', signature: 's', oldKey: 'k', newPin: null, createdAt: NOW });
    store.tx(w => {
      w.saveRelease(release('h3', 3));
      w.saveRelease(release('h1', 2));
      w.saveRelease(release('h2', 2));
      w.saveRelease({ ...release('h1', 2), signature: 'other' });
    });
    expect(store.read.releases('p9')).toEqual([release('h1', 2), release('h2', 2), release('h3', 3)]);
  });
});

describe('what the scheduler gets to know', () => {
  const input = (store: Store, helpers?: Record<string, Offer>) =>
    store.read.schedulerInput(NOW, { leadSlots: 2, workerSlots: 3, resourceBlock: null, ...(helpers && { helpers: new Map(Object.entries(helpers)) }) });
  const share = (store: Store, ...ids: string[]) => store.tx(w => w.setProjectHelpers('p1', ids.map(machineId => ({ machineId, sendIgnoredFiles: false })), NOW));

  it('says nothing about helpers while there are none', () => {
    const { candidates, projects, ...rest } = input(linked('m1'));
    expect(rest).not.toHaveProperty('machines');
    expect(projects.get('p1')).toEqual({ turnsLeft: 30, capResetsAt: null, workersRunning: 0 });
    for (const key of ['kind', 'role', 'machineId', 'makers']) expect(candidates[0]).not.toHaveProperty(key);
  });

  it('tells what was chosen, also where no helper is left to wait for, and why those that are away can do nothing', () => {
    const store = linked('m1', 'm2', 'm3');
    share(store, 'm1');
    store.tx(w => {
      w.updateTask('t1', { runsOn: 'm1' }, NOW);
      w.revokeMachine('m3', 'unlinked', NOW);
    });
    const now = store.read.schedulerInput(NOW, { leadSlots: 2, workerSlots: 3, resourceBlock: null, away: new Map([['m1', 'version']]) });
    expect(now.candidates[0]).toMatchObject({ kind: 'change', role: 'coder', roleTitle: 'Coder', runsOn: 'm1' });
    expect([...now.away!].map(([id, { why }]) => [id, why])).toEqual([['m1', 'version'], ['m2', 'offline']]);
    store.tx(w => w.updateProject('p1', { runsOn: 'helpers' }));
    share(store);
    const { candidates, projects } = input(store);
    expect(projects.get('p1')).toMatchObject({ runsOn: 'helpers' });
    expect(candidates[0]).toMatchObject({ kind: 'change' });
    expect(candidates[0]).not.toHaveProperty('runsOn');
  });

  it('joins the accounts of a helper with those here by their sign-in, and counts the worse of both', () => {
    const store = linked('m1', 'm2', 'm3');
    store.tx(w => {
      w.updateMachine('m2', { name: 'm1' });
      w.updateAccount('a1', { identity: ' Me@x ', limitedUntil: NOW + 5 });
      w.saveQuota('a1', [{ label: '5h', minutes: 300, usedPct: 10, resetsAt: null, model: null, source: 'here', observedAt: NOW }]);
      w.saveMachineAccounts('m1', [
        offered('me@X', { canWrite: false, limitedUntil: NOW + 3, readings: [{ label: '5h', minutes: 300, usedPct: 99, resetsAt: null, model: null, observedAt: NOW }] }),
        offered('somebody else'),
      ]);
      w.revokeMachine('m3', 'unlinked', NOW);
    });
    const machines = input(store, { m1: offer(), m2: offer(), m3: offer(), stranger: offer() }).machines;
    expect([...machines!].map(([id, { name }]) => [id, name])).toEqual([['m1', 'm1'], ['m2', 'm1 2']]);
    expect([...machines!.get('m1')!.accounts.keys()]).toEqual(['a1']);
    expect(machines!.get('m1')!.accounts.get('a1')).toMatchObject({ signedIn: true, canWrite: false, limitedUntil: NOW + 5, readings: [{ usedPct: 10 }, { usedPct: 99 }] });
    expect(machines!.get('m2')!.accounts.size).toBe(0);
  });

  it('counts a slot where it is used, and a turn of an account wherever it runs', () => {
    const store = linked('m1', 'm2');
    store.tx(w => {
      w.createTask(newTask('here'));
      for (const id of ['t1', 'here']) w.createSession(newSession(`s-${id}`, id));
      w.updateTask('t1', { machineId: 'm1' }, NOW);
      for (const id of ['t1', 'here']) move(w, id, 'running');
      startTurn(w, 'u1', 's-here');
      w.startTurn({ id: 'u2', sessionId: 's-t1', prompt: 'Go', startedAt: NOW, messageIds: [], machineId: 'm1' });
      w.startGateRun({ id: 'g1', taskId: 't1', phase: 'verify', gate: 'x', sha: SHA, configHash: 'c', logPath: 'x', startedAt: NOW, machineId: 'm2' });
    });
    const now = input(store, { m1: offer({ slots: 2, free: 2 }), m2: offer({ slots: 1, free: 1 }) });
    expect(now.slots.worker).toEqual({ total: 3, inUse: 1 });
    expect(now.projects.get('p1')?.workersRunning).toBe(3);
    expect(now.accounts.get('a1')?.running).toBe(2);
    // One it has been given and not yet counted itself.
    expect([...now.machines!.values()].map(({ offer: { free } }) => free)).toEqual([1, 0]);

    // What runs here for another main takes a slot here, and never one of a project.
    store.tx(w => {
      w.createRemoteJob(job('theirs', { direction: 'in', projectId: 'x', taskId: 'y' }));
      w.updateRemoteJob('m1', 'theirs', { state: 'running' });
    });
    expect(input(store).slots.worker.inUse).toBe(2);
  });

  it('says of a shared project what can go to a helper', () => {
    const store = linked('m1');
    share(store, 'm1');
    store.tx(w => {
      w.createTask(newTask('begun'));
      w.updateTask('begun', { worktree: 'C:/w' }, NOW);
      w.createTask(newTask('report', { kind: 'report' }));
      w.createTask(newTask('there'));
      w.updateTask('there', { machineId: 'm1' }, NOW);
    });
    const { candidates, projects } = input(store);
    expect(projects.get('p1')?.helpers).toEqual(['m1']);
    expect(candidates.map(({ id, kind, role, machineId }) => [id, kind, role, machineId])).toEqual([
      ['t1', 'change', 'coder', undefined],
      ['begun', undefined, undefined, undefined],
      ['report', 'report', 'coder', undefined],
      ['there', 'change', 'coder', 'm1'],
    ]);
  });

  it('keeps commits of a helper away from here until they are approved or the owner takes them over', () => {
    const store = linked('m1');
    const makers = () => input(store).candidates[0]?.makers;
    store.tx(w => {
      w.addTaskMaker('t1', 'm1', NOW);
      w.updateTask('t1', { headSha: SHA }, NOW);
    });
    expect(makers()).toEqual(['m1']);
    const approve = (id: string, headSha: string) =>
      store.tx(w => {
        w.createApproval({ id, projectId: 'p1', turnId: null, taskId: 't1', title: 'Merge', detail: { kind: 'merge', headSha, recommendation: null }, createdAt: NOW });
        w.resolveApproval(id, 'allowed', NOW);
      });
    approve('old', SHA2);
    expect(makers()).toEqual(['m1']);
    approve('new', SHA);
    expect(makers()).toBeUndefined();
    store.tx(w => w.updateTask('t1', { headSha: 'c'.repeat(40) }, NOW));
    expect(makers()).toEqual(['m1']);
    store.tx(w => w.updateTask('t1', { fromHelper: false }, NOW));
    expect(makers()).toBeUndefined();
  });

  it('starts nothing of a project that moves, and never looks at one that is elsewhere', () => {
    const store = linked('m1');
    store.tx(w => say(w, 'hello'));
    const main = (state: 'moving' | 'arrived' | 'conflict' | 'elsewhere') => {
      store.tx(w => w.setProjectMain('p1', { state, machineId: 'm1', epoch: 1 }));
      const { candidates, projects } = input(store);
      return [candidates.length, projects.get('p1')?.block?.code, projects.get('p1')?.block?.machineId];
    };
    expect(main('moving')).toEqual([2, 'handover', 'm1']);
    expect(main('arrived')).toEqual([2, 'handover', 'm1']);
    expect(main('conflict')).toEqual([2, 'main_conflict', 'm1']);
    expect(main('elsewhere')).toEqual([0, undefined, undefined]);
  });

  it('keeps the helper of a wait reason', () => {
    const store = linked('m1');
    const reason = { code: 'machine_offline' as const, text: 'Mac is not connected', until: null, machineId: 'm1' };
    expect(store.tx(w => w.setTaskWait('t1', [reason], null))).toBe(true);
    expect(store.tx(w => w.setTaskWait('t1', [reason], null))).toBe(false);
    expect(store.read.task('t1')?.wait).toEqual([reason]);
  });
});
