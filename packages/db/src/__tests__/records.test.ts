import { describe, expect, it } from 'vitest';
import {
  answerKey, AUTO_MODEL, DEFAULT_SETTINGS, MAX_NOTES, MAX_START_FAILURES, noteSchema, QUOTA_STALE_MS, TEAM_TEMPLATE,
  type NewMessage, type QuotaReading, type RoleBinding, type Store, type TokenUse, type WaitReason, type Writer,
} from '@orc/contracts';
import {
  codeOf, core, HOUR, MINUTE, move, newAccount, newHold, newMessage, newNote, newProject, newSession, newTask, NOW, open, seeded, SHA, SHA2, startTurn,
} from './fixture.ts';

const reading = (more: Partial<QuotaReading> = {}): QuotaReading => ({
  label: '5h', minutes: 300, usedPct: 50, resetsAt: null, model: null, observedAt: NOW, source: 'test', ...more,
});
const reason = (more: Partial<WaitReason> = {}): WaitReason => ({ code: 'slots', text: 'All busy', until: null, ...more });

describe('projects', () => {
  it('starts with a read-only lead and safe defaults', () => {
    const store = open();
    store.tx(w => w.createProject(newProject()));
    expect(store.read.project('p1')).toMatchObject({ mergePolicy: 'manual', approvalMode: 'ask', maxTurnsPerHour: 30, leadWait: [], rules: '', copyFiles: [], archivedAt: null });
    const { name, title, access, instructions } = TEAM_TEMPLATE[0]!;
    expect(store.read.roles('p1')).toEqual([{ projectId: 'p1', name, title, access, instructions, bindings: [], active: true, reportsTo: 'lead', contacts: [] }]);
    expect([name, title]).toEqual(['lead', 'Manager']);
    expect(store.read.projectView('p1')?.progress).toEqual({ merged: 0, total: 0 });
  });

  it('refuses the same folder or name twice', () => {
    const store = seeded();
    expect(codeOf(() => store.tx(w => w.createProject(newProject('p2', { rootPath: 'C:/code/p1' }))))).toBe('conflict');
    expect(codeOf(() => store.tx(w => w.createProject(newProject('p2', { name: 'p1' }))))).toBe('conflict');
  });

  it('keeps the rules and the files to copy, and shows only the files', () => {
    const store = seeded();
    store.tx(w => w.updateProject('p1', { rules: 'Speak plainly', copyFiles: ['.env'] }));
    expect(store.read.project('p1')).toMatchObject({ rules: 'Speak plainly', copyFiles: ['.env'] });
    expect(store.read.projectView('p1')?.copyFiles).toEqual(['.env']);
    expect(store.read.projectView('p1')).not.toHaveProperty('rules');
    expect(store.read.snapshot('p1', NOW)?.rules).toBe('Speak plainly');
  });

  it('restores a removed project with its history and without full access', () => {
    const store = seeded();
    store.tx(w => {
      w.updateProject('p1', { approvalMode: 'full', mergePolicy: 'lead' });
      w.createTask(newTask('t1'));
      w.archiveProject('p1', NOW);
    });
    expect(store.read.projects()).toEqual([]);
    expect(store.read.tasks({})).toEqual([]);
    expect(store.read.overview(NOW)).toMatchObject({ projects: [], tasks: [] });
    expect(store.read.project('p1')?.archivedAt).toBe(NOW);
    expect(store.read.projectByPath('C:/code/p1')?.id).toBe('p1');

    expect(store.tx(w => w.createProject(newProject('p9', { name: 'Again', rootPath: 'C:/code/p1' })))).toBe('p1');
    expect(store.read.project('p1')).toMatchObject({ name: 'Again', approvalMode: 'ask', mergePolicy: 'lead', archivedAt: null });
    expect(store.read.roles('p1').map(role => role.name)).toEqual(['lead', 'coder']);
    expect(store.read.tasks({}).map(task => task.id)).toEqual(['t1']);
    expect(store.read.project('p9')).toBeNull();
  });

  it('uses the defaults for what is given as undefined, as an optional field of a request is', () => {
    const store = seeded();
    store.tx(w => {
      w.createProject(newProject('p2', { maxTurnsPerHour: undefined, mergePolicy: undefined }));
      w.createAccount(newAccount('a2', { maxParallel: undefined, monthlyBudgetUsd: undefined }));
    });
    expect(store.read.project('p2')).toMatchObject({ maxTurnsPerHour: 30, mergePolicy: 'manual' });
    expect(store.read.account('a2')).toMatchObject({ maxParallel: 2, monthlyBudgetUsd: null });
  });

  it('says whether the reasons of the lead changed', () => {
    const store = seeded();
    const set = (reasons: WaitReason[]) => store.tx(w => w.setLeadWait('p1', reasons));
    expect(set([])).toBe(false);
    expect(set([reason()])).toBe(true);
    expect(set([{ until: null, text: 'All busy', code: 'slots' }])).toBe(false);
    expect(store.read.projectView('p1')?.leadWait).toEqual([reason()]);
    expect(codeOf(() => store.tx(w => w.setLeadWait('nope', [])))).toBe('not_found');
  });
});

describe('accounts', () => {
  it('allows one sign-in per provider and each login once', () => {
    const store = seeded();
    store.tx(w => {
      w.createAccount(newAccount('a2'));
      w.createAccount(newAccount('x1', { provider: 'codex' }));
      w.updateAccount('a1', { status: 'signing_in', identity: 'me@example.com' });
      w.updateAccount('x1', { status: 'signing_in' });
    });
    const update = (patch: object) => codeOf(() => store.tx(w => w.updateAccount('a2', patch)));
    expect(update({ status: 'signing_in' })).toBe('conflict');
    expect(update({ identity: 'me@example.com' })).toBe('conflict');
    expect(update({ alias: 'a1' })).toBe('conflict');
    expect(update({ enabled: false, alias: undefined })).toBe('no error');
    expect(store.read.account('a2')).toMatchObject({ alias: 'a2', enabled: false, maxParallel: 2 });
    expect(store.read.accountByIdentity('claude', 'subscription', 'me@example.com')?.id).toBe('a1');
    expect(store.read.accountByIdentity('claude', 'api_key', 'me@example.com')).toBeNull();
  });

  it('removes an account but keeps the row for its sessions, and lets the same login back in', () => {
    const store = seeded();
    store.tx(w => {
      w.updateAccount('a1', { identity: 'me' });
      w.createSession(newSession('s1', null));
      startTurn(w, 'u1', 's1');
    });
    expect(codeOf(() => store.tx(w => w.removeAccount('a1', NOW)))).toBe('busy');
    store.tx(w => {
      w.endTurn('u1', { outcome: 'ok', at: NOW });
      w.removeAccount('a1', NOW);
    });
    expect(store.read.accounts()).toEqual([]);
    expect(store.read.accountByIdentity('claude', 'subscription', 'me')).toBeNull();
    expect(store.read.account('a1')?.removedAt).toBe(NOW);
    expect(store.read.session('s1')?.accountId).toBe('a1');
    expect(store.read.role('p1', 'coder')?.bindings).toEqual([]);
    store.tx(w => {
      w.createAccount(newAccount('a2', { alias: 'a1', homeDir: 'C:/homes/a1' }));
      w.updateAccount('a2', { identity: 'me' });
    });
    expect(store.read.accountViews().map(a => a.id)).toEqual(['a2']);
  });

  it('never lets an unknown quota replace a known one that still applies', () => {
    const store = seeded();
    const save = (...list: QuotaReading[]) => {
      store.tx(w => w.saveQuota('a1', list));
      return store.read.quotaReadings('a1');
    };
    save(reading(), reading({ label: 'weekly', usedPct: 10, resetsAt: NOW + HOUR }));
    const unknown = (label: string, observedAt: number) => reading({ label, usedPct: null, observedAt });

    expect(save(unknown('5h', NOW + 1), unknown('weekly', NOW + 1)).map(r => r.usedPct)).toEqual([50, 10]);
    // The first is stale by now, the second holds until its reset.
    expect(save(unknown('5h', NOW + QUOTA_STALE_MS + 1), unknown('weekly', NOW + QUOTA_STALE_MS + 1)).map(r => r.usedPct)).toEqual([null, 10]);
    expect(save(unknown('weekly', NOW + HOUR)).map(r => r.usedPct)).toEqual([null, null]);
    expect(save(reading({ usedPct: 3 })).map(r => [r.label, r.usedPct])).toEqual([['5h', 3], ['weekly', null]]);
    expect(store.read.accountView('a1')?.readings).toHaveLength(2);
    // Two sources for one window, saved together.
    expect(save(reading({ label: 'weekly', usedPct: 99 }), unknown('weekly', NOW)).map(r => r.usedPct)).toEqual([3, 99]);
  });
});

describe('start failures', () => {
  const setup = () => {
    const store = seeded();
    const fail = (signature: string, model: string | null = null, at = NOW) =>
      store.tx(w => w.countStartFailure('a1', model, { signature, reason: `Reason ${signature}`, at }));
    return { store, fail, blocked: () => store.read.accountView('a1')?.blocked };
  };

  it('blocks one model after the same failure three times in a row', () => {
    const { store, fail, blocked } = setup();
    expect(MAX_START_FAILURES).toBe(3);
    expect([fail('x'), fail('x'), fail('y'), fail('x'), fail('x')]).toEqual([false, false, false, false, false]);
    // Another model is counted on its own, and so is the provider's own choice.
    expect([fail('x', 'opus'), fail('x', 'opus')]).toEqual([false, false]);
    expect(blocked()).toEqual([]);
    expect(fail('x')).toBe(true);
    expect(blocked()).toEqual([{ model: null, reason: 'Reason x' }]);
    expect(fail('x', 'opus')).toBe(true);
    expect(store.read.accountView('a1')?.blocked.map(block => block.model)).toEqual([null, 'opus']);
  });

  it('keeps a block, whatever else fails, until it is lifted', () => {
    const { store, fail, blocked } = setup();
    for (const model of [null, 'opus']) for (let i = 0; i < 3; i++) fail('x', model);
    // Such as a turn that had already started beside it.
    expect([fail('y'), fail('x')]).toEqual([false, false]);
    expect(blocked()).toEqual([{ model: null, reason: 'Reason x' }, { model: 'opus', reason: 'Reason x' }]);
    store.tx(w => w.clearStartFailures('a1', null));
    expect(blocked()).toEqual([{ model: 'opus', reason: 'Reason x' }]);
    store.tx(w => w.clearStartFailures('a1'));
    expect(blocked()).toEqual([]);
    expect(fail('x', 'opus')).toBe(false);
  });

  it('starts again at one after a turn that really started', () => {
    const { store, fail } = setup();
    expect([fail('x'), fail('x')]).toEqual([false, false]);
    store.tx(w => w.clearStartFailures('a1', null));
    expect([fail('x'), fail('x'), fail('x')]).toEqual([false, false, true]);
  });

  it('leaves nothing behind for an account that is gone', () => {
    const { store, fail } = setup();
    for (let i = 0; i < 3; i++) fail('x');
    store.tx(w => w.removeAccount('a1', NOW));
    expect(blockedOf(store)).toEqual([]);
    expect(codeOf(() => fail('x'))).toBe('not_found');
    expect(blockedOf(store)).toEqual([]);
    expect(codeOf(() => store.tx(w => w.clearStartFailures('nope')))).toBe('not_found');
  });
  const blockedOf = (store: ReturnType<typeof seeded>) => store.read.accountView('a1')?.blocked;
});

describe('notes', () => {
  const agent = { by: 'agent', role: 'Developer', projectId: 'p1', taskId: null } as const;

  it('lists pinned ones first, then the newest, and keeps projects apart', () => {
    const store = seeded();
    store.tx(w => {
      w.createProject(newProject('p2'));
      w.createNote(newNote('old', { author: agent }));
      w.createNote(newNote('same-time'));
      w.createNote(newNote('pinned', { createdAt: NOW - 5, pinned: true }));
      w.createNote(newNote('new', { createdAt: NOW + 5 }));
      w.createNote(newNote('other', { projectId: 'p2' }));
      w.createNote(newNote('all', { projectId: null }));
      w.createNote(newNote('proposal', { projectId: null, author: agent, approved: false, createdAt: NOW + 1 }));
    });
    const ids = (projectId: string | null) => store.read.notes(projectId).map(note => note.id);
    expect(ids('p1')).toEqual(['pinned', 'new', 'same-time', 'old']);
    expect(ids(null)).toEqual(['proposal', 'all']);
    expect(store.read.note('old')).toEqual(noteSchema.parse(newNote('old', { author: agent })));
    expect(store.read.note('nope')).toBeNull();
  });

  it('changes only what is named, and keeps the author', () => {
    const store = seeded();
    store.tx(w => {
      w.createNote(newNote('n1', { projectId: null, author: agent, approved: false }));
      w.updateNote('n1', { approved: true, text: undefined }, NOW + 1);
    });
    expect(store.read.note('n1')).toEqual(newNote('n1', { projectId: null, author: agent, updatedAt: NOW + 1, usedAt: NOW + 1 }));
    store.tx(w => w.updateNote('n1', { text: 'New', pinned: true }, NOW + 2));
    expect(store.read.note('n1')).toMatchObject({ text: 'New', pinned: true, author: agent, createdAt: NOW, updatedAt: NOW + 2 });
    store.tx(w => w.deleteNote('n1'));
    expect(store.read.notes(null)).toEqual([]);
    expect(codeOf(() => store.tx(w => w.deleteNote('n1')))).toBe('not_found');
    expect(codeOf(() => store.tx(w => w.updateNote('n1', { pinned: true }, NOW)))).toBe('not_found');
  });

  it('lets only a proposal of an agent for all projects wait for approval', () => {
    const store = seeded();
    const create = (more: Parameters<typeof newNote>[1]) => codeOf(() => store.tx(w => w.createNote(newNote('n1', { approved: false, ...more }))));
    expect(create({ author: agent })).toBe('rule_broken');
    expect(create({ projectId: null })).toBe('rule_broken');
    expect(create({ projectId: 'nope', approved: true })).toBe('not_found');
    expect(create({ projectId: null, author: agent })).toBe('no error');
    expect(create({ projectId: null, author: agent })).toBe('conflict');
  });

  it('stops at the limit, for each project and for the notes of all projects', () => {
    const store = seeded();
    store.tx(w => { for (let i = 0; i < MAX_NOTES; i++) w.createNote(newNote(`n${i}`)); });
    const create = (projectId: string | null) => codeOf(() => store.tx(w => w.createNote(newNote('more', { projectId }))));
    expect(create('p1')).toBe('rule_broken');
    expect(create(null)).toBe('no error');
    store.tx(w => { w.deleteNote('more'); w.deleteNote('n0'); });
    expect(create('p1')).toBe('no error');
  });

  it('counts proposals apart, so that agents never use up the room of the owner', () => {
    const store = seeded();
    const propose = (id: string) => codeOf(() => store.tx(w => w.createNote(newNote(id, { projectId: null, author: agent, approved: false }))));
    const approve = (id: string) => codeOf(() => store.tx(w => w.updateNote(id, { approved: true }, NOW)));
    for (let i = 0; i < 50; i++) expect(propose(`p${i}`)).toBe('no error');
    expect(propose('one-more')).toBe('rule_broken');
    store.tx(w => { for (let i = 0; i < MAX_NOTES - 1; i++) w.createNote(newNote(`n${i}`, { projectId: null })); });

    // An approved one leaves the waiting ones and joins the notes, whose limit counts then.
    expect(approve('p0')).toBe('no error');
    expect(propose('one-more')).toBe('no error');
    expect(approve('p1')).toBe('rule_broken');
    expect(store.read.note('p1')?.approved).toBe(false);
    expect(codeOf(() => store.tx(w => w.createNote(newNote('of-the-owner', { projectId: null }))))).toBe('rule_broken');
    // Saying yes a second time adds nothing.
    expect(approve('p0')).toBe('no error');
    expect(approve('nope')).toBe('not_found');
  });

  it('hides the notes of a removed project and brings them back with it', () => {
    const store = seeded();
    store.tx(w => {
      w.createNote(newNote('n1'));
      w.archiveProject('p1', NOW);
    });
    expect(store.read.notes('p1')).toEqual([]);
    expect(codeOf(() => store.tx(w => w.createNote(newNote('n2'))))).toBe('not_found');
    store.tx(w => w.createProject(newProject('p9', { rootPath: 'C:/code/p1' })));
    expect(store.read.notes('p1').map(note => note.id)).toEqual(['n1']);
  });
});

describe('roles', () => {
  it('allows one subscription and one API key per provider', () => {
    const store = seeded();
    store.tx(w => {
      w.createAccount(newAccount('a2'));
      w.createAccount(newAccount('k1', { auth: 'api_key' }));
      w.createAccount(newAccount('x1', { provider: 'codex' }));
    });
    const save = (ids: string[], name = 'coder', access: 'read' | 'write' = 'write') =>
      codeOf(() => store.tx(w => w.saveRole('p1', name, { title: 'Coder', access, instructions: '', bindings: ids.map((accountId, rank) => ({ accountId, rank, model: null })) })));

    expect(save(['a1', 'a2'])).toBe('rule_broken');
    expect(store.read.role('p1', 'coder')?.bindings).toEqual([{ accountId: 'a1', rank: 0, model: null }]);
    expect(save(['x1', 'k1', 'a2'])).toBe('no error');
    expect(store.read.role('p1', 'coder')?.bindings.map(b => b.accountId)).toEqual(['x1', 'k1', 'a2']);
    expect(save(['nope'])).toBe('not_found');
    expect(save([], 'lead', 'write')).toBe('rule_broken');
    expect(codeOf(() => store.tx(w => w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null }, { accountId: 'x1', rank: 0, model: null }] })))).toBe('invalid');
  });

  it('keeps a model per account, and replaces it with the bindings', () => {
    const store = seeded();
    store.tx(w => w.createAccount(newAccount('x1', { provider: 'codex' })));
    const save = (bindings: RoleBinding[]) => {
      store.tx(w => w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings }));
      return store.read.role('p1', 'coder')?.bindings;
    };
    const first: RoleBinding[] = [{ accountId: 'a1', rank: 0, model: 'opus' }, { accountId: 'x1', rank: 1, model: AUTO_MODEL }];
    expect(save(first)).toEqual(first);
    const second: RoleBinding[] = [{ accountId: 'x1', rank: 0, model: 'gpt-5-codex' }, { accountId: 'a1', rank: 1, model: null }];
    expect(save(second)).toEqual(second);
  });

  it('has to stay able to write while unfinished tasks use it', () => {
    const store = seeded();
    store.tx(w => w.createTask(newTask('t1')));
    const save = (access: 'read' | 'write') =>
      codeOf(() => store.tx(w => w.saveRole('p1', 'coder', { title: 'Coder', access, instructions: 'New', bindings: [] })));
    expect(save('read')).toBe('conflict');
    expect(store.read.role('p1', 'coder')).toMatchObject({ title: 'Coder', access: 'write', instructions: '' });
    expect(save('write')).toBe('no error');
    store.tx(w => move(w, 't1', 'closed'));
    expect(save('read')).toBe('no error');
  });

  it('reports to the Manager and asks nobody else, until the owner says otherwise', () => {
    const store = seeded();
    const role = { title: 'Coder', access: 'write' as const, instructions: '', bindings: [] };
    expect(store.read.role('p1', 'coder')).toMatchObject({ reportsTo: 'lead', contacts: [] });
    store.tx(w => {
      w.saveRole('p1', 'tester', role);
      w.saveRole('p1', 'writer', role);
      w.saveRole('p1', 'coder', { ...role, reportsTo: 'owner', contacts: ['tester', 'writer'] });
    });
    // Left out means as before.
    store.tx(w => w.saveRole('p1', 'coder', { ...role, title: 'Builder' }));
    expect(store.read.role('p1', 'coder')).toMatchObject({ title: 'Builder', reportsTo: 'owner', contacts: ['tester', 'writer'] });
    store.tx(w => w.deleteRole('p1', 'tester'));
    expect(store.read.role('p1', 'coder')?.contacts).toEqual(['writer']);
    store.tx(w => w.saveRole('p1', 'coder', { ...role, reportsTo: 'lead', contacts: [] }));
    expect(store.read.role('p1', 'coder')).toMatchObject({ reportsTo: 'lead', contacts: [] });
  });

  it('can be deleted once no unfinished task uses it', () => {
    const store = seeded();
    store.tx(w => w.createTask(newTask('t1')));
    const remove = (name: string) => codeOf(() => store.tx(w => w.deleteRole('p1', name)));
    expect(remove('coder')).toBe('conflict');
    store.tx(w => move(w, 't1', 'cancelled'));
    expect(remove('coder')).toBe('no error');
    expect(remove('coder')).toBe('not_found');
    expect(remove('lead')).toBe('rule_broken');
    expect(store.read.taskView('t1')?.role).toBe('coder');
  });
});

describe('models', () => {
  const opus = { id: 'opus', name: 'Opus', description: 'For hard work', isDefault: true };

  it('keeps those of an account, and starts without any', () => {
    const store = seeded();
    expect(store.read.account('a1')?.models).toEqual([]);
    store.tx(w => w.updateAccount('a1', { models: [opus] }));
    expect(store.read.account('a1')?.models).toEqual([opus]);
    expect(store.read.accountView('a1')?.models).toEqual([opus]);
    expect(store.read.overview(NOW).accounts[0]?.models).toEqual([opus]);
    // Another change leaves them alone.
    store.tx(w => w.updateAccount('a1', { enabled: false }));
    expect(store.read.account('a1')?.models).toEqual([opus]);
  });

  it('keeps the one of a task until it is changed or taken back', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1', { model: 'opus' }));
      w.createTask(newTask('t2'));
    });
    expect(store.read.tasks({ projectId: 'p1' }).map(task => task.model)).toEqual(['opus', null]);
    store.tx(w => w.updateTask('t1', { priority: 3 }, NOW));
    expect(store.read.taskView('t1')?.model).toBe('opus');
    store.tx(w => w.updateTask('t1', { model: null }, NOW));
    expect(store.read.task('t1')?.model).toBeNull();
  });
});

describe('report tasks', () => {
  const MACHINE = { leadSlots: 1, workerSlots: 1, resourceBlock: null };
  const withReport = () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('r1', { kind: 'report' }));
      w.createTask(newTask('t1', { dependsOn: ['r1'] }));
    });
    return store;
  };

  it('can never be checked or merged, and changes never end as an accepted report', () => {
    const store = withReport();
    for (const state of ['verifying', 'merging', 'merged', 'closed'] as const) expect(codeOf(() => store.tx(w => move(w, 'r1', state)))).not.toBe('no error');
    expect(codeOf(() => store.tx(w => move(w, 't1', 'accepted')))).not.toBe('no error');
    expect(codeOf(() => store.tx(w => w.updateTask('r1', { headSha: 'a'.repeat(40) }, NOW)))).not.toBe('no error');
  });

  it('holds up what depends on it until it is accepted, and then counts as done', () => {
    const store = withReport();
    const waitsFor = () => store.read.schedulerInput(NOW, MACHINE).candidates.find(({ id }) => id === 't1')?.unmergedDeps.map(({ id }) => id);
    expect(waitsFor()).toEqual(['r1']);
    store.tx(w => move(w, 'r1', 'accepted'));
    expect(waitsFor()).toEqual([]);
    expect(store.read.projectView('p1')?.progress).toEqual({ merged: 1, total: 2 });
  });

  it('runs with read access whatever its role may do, and lets the role stop writing', () => {
    const store = withReport();
    const access = (id: string) => store.read.schedulerInput(NOW, MACHINE).candidates.find(row => row.id === id)?.access;
    expect([access('r1'), access('t1')]).toEqual(['read', 'write']);
    const readOnly = () => codeOf(() => store.tx(w => w.saveRole('p1', 'coder', { title: 'Coder', access: 'read', instructions: '', bindings: [] })));
    expect(readOnly()).toBe('conflict');
    store.tx(w => move(w, 't1', 'cancelled'));
    expect(readOnly()).toBe('no error');
    // Its role has to stay, though.
    expect(codeOf(() => store.tx(w => w.deleteRole('p1', 'coder')))).toBe('conflict');
  });

  it('shows the report that was handed in last, under an id of its own', () => {
    const store = withReport();
    expect(store.read.taskDetail('r1')?.report).toBeNull();
    store.tx(w => w.updateTask('r1', { submission: { turnId: 'u1', summary: 'S', report: '# Found' } }, NOW));
    expect(store.read.taskDetail('r1')).toMatchObject({ submissionSummary: 'S', report: { id: 'u1', text: '# Found' } });
  });
});

describe('tasks', () => {
  it('refuses cycles, unknown dependencies and roles that cannot finish the work', () => {
    const store = seeded();
    store.tx(w => {
      w.saveRole('p1', 'reviewer', { title: 'Coder', access: 'read', instructions: '', bindings: [] });
      w.createProject(newProject('p2'));
      w.saveRole('p2', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [] });
      w.createTask(newTask('other', { projectId: 'p2' }));
      w.createTask(newTask('t1'));
      w.createTask(newTask('t2', { dependsOn: ['t1', 't1'] }));
      w.createTask(newTask('t3', { dependsOn: ['t2', 't1'] }));
    });
    const create = (more: object) => codeOf(() => store.tx(w => w.createTask(newTask('t9', more))));
    expect(create({ dependsOn: ['t9'] })).toBe('dependency_cycle');
    expect(create({ dependsOn: ['nope'] })).toBe('not_found');
    expect(create({ dependsOn: ['other'] })).toBe('rule_broken');
    expect(create({ role: 'nope' })).toBe('not_found');
    expect(create({ role: 'reviewer' })).toBe('rule_broken');
    expect(create({ role: 'lead' })).toBe('rule_broken');
    expect(create({ projectId: 'nope' })).toBe('not_found');
    expect(store.read.task('t9')).toBeNull();

    // A report needs nobody who can write.
    expect(create({ role: 'reviewer', kind: 'report' })).toBe('no error');
    expect(create({ id: 't10', role: 'lead', kind: 'report' })).not.toBe('no error');
    expect(store.read.taskView('t9')).toMatchObject({ kind: 'report' });
    expect(store.read.taskView('t1')).toMatchObject({ kind: 'change' });

    const depend = (id: string, on: string[]) => codeOf(() => store.tx(w => w.setTaskDependencies(id, on, NOW + 1)));
    expect(depend('t1', ['t3'])).toBe('dependency_cycle');
    expect(store.read.task('t1')?.dependsOn).toEqual([]);
    expect(store.read.task('t3')?.dependsOn).toEqual(['t2', 't1']);
    expect(store.read.dependents('t1')).toEqual(['t2', 't3']);
    expect(depend('t2', [])).toBe('no error');
    expect(depend('t1', ['t3'])).toBe('dependency_cycle');
    expect(depend('t3', [])).toBe('no error');
    expect(depend('t1', ['t3'])).toBe('no error');
    store.tx(w => move(w, 't2', 'running'));
    expect(depend('t2', ['t1'])).toBe('conflict');
  });

  it('lists the highest priority first, then the oldest', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('late', { createdAt: NOW + 5 }));
      w.createTask(newTask('early'));
      w.createTask(newTask('high', { createdAt: NOW + 9, priority: 5 }));
    });
    expect(store.read.tasks({ projectId: 'p1' }).map(task => task.id)).toEqual(['high', 'early', 'late']);
    expect(store.read.tasks({ states: ['running'] })).toEqual([]);
    expect(store.read.tasks({ states: [] })).toEqual([]);
  });

  it('stores a transition only from the expected state, and ends the wait', () => {
    const store = seeded();
    store.tx(w => w.createTask(newTask('t1')));
    const wait = (reasons: WaitReason[], until: number | null = null) => store.tx(w => w.setTaskWait('t1', reasons, until));
    expect(wait([reason()])).toBe(true);
    expect(wait([reason()])).toBe(false);
    expect(wait([reason()], NOW)).toBe(true);
    expect(store.read.taskView('t1')).toMatchObject({ wait: [reason()], waitUntil: NOW });

    store.tx(w => w.applyTransition('t1', 'ready', core('running', { errorCount: 1, interruptions: 2, mergeRecorded: true }), NOW + 7));
    expect(store.read.task('t1')).toMatchObject({ state: 'running', errorCount: 1, interruptions: 2, mergeRecorded: true, wait: [], waitUntil: null, updatedAt: NOW + 7 });
    expect(codeOf(() => store.tx(w => w.applyTransition('t1', 'ready', core('cancelled'), NOW)))).toBe('conflict');
    expect(codeOf(() => wait([reason()]))).toBe('conflict');
    expect(wait([])).toBe(false);
    // For a slot in which its checks can run.
    store.tx(w => w.applyTransition('t1', 'running', core('verifying'), NOW + 8));
    expect(wait([reason()])).toBe(true);
  });

  it('counts the setbacks of a check or merge until the state changes', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.applyTransition('t1', 'ready', core('merging'), NOW);
      w.updateTask('t1', { setbacks: { failed: 2, moved: 1 } }, NOW);
      w.applyTransition('t1', 'merging', core('merging', { mergeRecorded: true }), NOW);
    });
    expect(store.read.task('t1')!.setbacks).toEqual({ failed: 2, moved: 1 });
    store.tx(w => w.applyTransition('t1', 'merging', core('ready'), NOW));
    expect(store.read.task('t1')!.setbacks).toEqual({});
  });

  it('keeps every field of a patch and leaves the others alone', () => {
    const store = seeded();
    const handoff = { goal: 'g', decisions: [], done: ['x'], checks: [], remaining: [], risks: [], commits: [{ sha: SHA, subject: 's' }], by: 'agent' as const, at: NOW };
    store.tx(w => {
      w.createTask(newTask('t1', { priority: 3 }));
      w.updateTask('t1', { submission: { turnId: 'u1', summary: 'Done' }, flags: [{ kind: 'protected', path: 'x' }], handoff, headSha: SHA, brief: undefined }, NOW + 1);
    });
    expect(store.read.task('t1')).toMatchObject({ brief: 'Do it', priority: 3, submission: { turnId: 'u1', summary: 'Done' }, flags: [{ kind: 'protected', path: 'x' }], handoff, updatedAt: NOW + 1 });
    expect(store.read.taskDetail('t1')).toMatchObject({ submissionSummary: 'Done', handoff });
    store.tx(w => w.updateTask('t1', { submission: null, handoff: null }, NOW + 2));
    expect(store.read.task('t1')).toMatchObject({ submission: null, handoff: null, headSha: SHA });
  });
});

describe('the end of a goal', () => {
  const planned = (w: Writer, ...ids: string[]) => ids.forEach(id => w.createTask(newTask(id, { createdBy: 'lead' })));
  const isOver = (store: Store) => store.read.isGoalOver('p1');

  it('comes with the last open task, when the Manager made several since the owner wrote', () => {
    const store = seeded();
    store.tx(w => {
      w.createMessage(newMessage('goal'));
      planned(w, 't1', 't2', 't3');
      move(w, 't1', 'merged');
      move(w, 't2', 'closed');
    });
    expect(isOver(store)).toBe(false);
    store.tx(w => move(w, 't3', 'needs_owner'));
    expect(isOver(store)).toBe(false);
    store.tx(w => move(w, 't3', 'cancelled'));
    expect(isOver(store)).toBe(true);
    expect(store.read.isGoalOver('p2')).toBe(false);

    // What the owner gives straight to a worker afterwards would otherwise wake the Manager each time.
    store.tx(w => {
      w.createTask(newTask('t4', { createdBy: 'owner' }));
      move(w, 't4', 'merged');
    });
    expect(isOver(store)).toBe(false);
  });

  it('is none for a single task, for tasks of the owner, and for those of an earlier goal', () => {
    const store = seeded();
    store.tx(w => {
      planned(w, 't1', 't2');
      for (const id of ['t1', 't2']) move(w, id, 'merged');
      w.createMessage(newMessage('next'));
      planned(w, 't3');
      w.createTask(newTask('t4', { createdBy: 'owner' }));
      w.createTask(newTask('t5'));
      for (const id of ['t3', 't4', 't5']) move(w, id, 'merged');
    });
    expect(isOver(store)).toBe(false);
  });

  it('is not put off by an answer or a question of the owner, a message to a worker or one of the app', () => {
    const store = seeded();
    store.tx(w => {
      planned(w, 't1', 't2');
      w.createMessage(newMessage('m1', { idempotencyKey: answerKey('q1') }));
      w.createMessage(newMessage('m2', { recipient: 'task:t1' }));
      w.createMessage(newMessage('m3', { sender: 'system' }));
      w.createMessage(newMessage('m4', { body: 'How far are you?' }));
      for (const id of ['t1', 't2']) move(w, id, 'merged');
    });
    expect(isOver(store)).toBe(true);
  });
});

describe('sessions and turns', () => {
  it('adds up what the turns of a task used, and says nothing while none has said it', () => {
    const store = seeded();
    const use = (inputTokens: number) => ({ inputTokens, cachedTokens: 20, cacheWriteTokens: 0, outputTokens: 3 });
    const turn = (id: string, sessionId: string, usage?: TokenUse) =>
      store.tx(w => {
        startTurn(w, id, sessionId);
        w.endTurn(id, { outcome: 'ok', at: NOW, ...(usage && { usage }) });
      });
    store.tx(w => {
      w.createTask(newTask('t1', { planAfter: true }));
      w.createTask(newTask('t2'));
      w.createSession(newSession('s1', 't1'));
      w.createSession(newSession('s2', 't2'));
      w.createSession(newSession('l1', null));
    });
    turn('u1', 's1');
    expect(store.read.taskView('t1')?.usage).toBeNull();
    expect(store.read.turn('u1')).toMatchObject({ inputTokens: null, cachedTokens: null, cacheWriteTokens: null, outputTokens: null });

    turn('u2', 's1', use(0));
    expect(store.read.turn('u2')).toMatchObject(use(0));
    // Another session of the same task counts, another task and the Manager don't.
    store.tx(w => {
      w.updateSession('s1', { endedAt: NOW });
      w.createSession(newSession('s3', 't1'));
    });
    turn('u3', 's3', use(5));
    turn('u4', 's2', use(100));
    turn('u5', 'l1', use(1000));
    expect(store.read.taskView('t1')?.usage).toEqual({ inputTokens: 5, cachedTokens: 40, cacheWriteTokens: 0, outputTokens: 6 });
    expect(store.read.tasks({}).map(({ id, planAfter }) => [id, planAfter])).toEqual([['t1', true], ['t2', false]]);
    expect(store.read.task('t1')).not.toHaveProperty('usage');
  });

  it('has one open session per task and one open lead per project', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('l1', null));
      w.createSession(newSession('s1', 't1'));
    });
    const create = (id: string, taskId: string | null) => codeOf(() => store.tx(w => w.createSession(newSession(id, taskId, { createdAt: NOW + 1 }))));
    expect(create('l2', null)).toBe('conflict');
    expect(create('s2', 't1')).toBe('conflict');
    expect(create('s2', 'nope')).toBe('not_found');
    expect(store.read.taskView('t1')).toMatchObject({ sessionId: 's1', accountId: 'a1' });

    store.tx(w => {
      w.updateSession('l1', { endedAt: NOW, archivedAt: NOW, tokenHash: 'h1' });
      w.updateSession('s1', { endedAt: NOW });
    });
    expect(store.read.openLeadSession('p1')).toBeNull();
    expect(store.read.lastLeadSession('p1')?.id).toBe('l1');
    expect(store.read.sessionByTokenHash('h1')?.id).toBe('l1');
    expect(store.read.taskView('t1')).toMatchObject({ sessionId: null, accountId: null });
    expect(create('l2', null)).toBe('no error');
    expect(create('s2', 't1')).toBe('no error');
    expect(store.read.lastLeadSession('p1')?.id).toBe('l2');
    expect(store.read.openTaskSession('t1')?.id).toBe('s2');

    store.tx(w => w.clearSessionTokens());
    expect(store.read.sessionByTokenHash('h1')).toBeNull();
  });

  it('finds sessions by title and by what was said in them', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null, { title: 'Übersicht 100%' }));
      w.updateSession('l1', { endedAt: NOW });
      w.createSession(newSession('l2', null, { createdAt: NOW + 1 }));
      w.createMessage(newMessage('m1', { sessionId: 'l1', body: 'Fix the Login page' }));
      startTurn(w, 'u1', 'l2', ['m1']);
      w.createMessage(newMessage('m2', { sessionId: 'l2', sender: 'lead', recipient: 'owner', body: 'I made a plan' }));
    });
    const find = (query?: string, archived = false) => store.read.sessionViews({ projectId: 'p1', archived, query }).map(s => s.id);
    expect(find()).toEqual(['l2', 'l1']);
    expect(find('  ')).toEqual(['l2', 'l1']);
    expect(find('übersicht')).toEqual(['l1']);
    expect(find('0%')).toEqual(['l1']);
    expect(find('%')).toEqual(['l1']);
    // Written in one session, read by the next.
    expect(find('login')).toEqual(['l2', 'l1']);
    expect(find('plan')).toEqual(['l2']);
    expect(find(undefined, true)).toEqual([]);
  });

  it('runs one turn per session and never ends one twice', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null));
      startTurn(w, 'u1', 'l1');
    });
    expect(codeOf(() => store.tx(w => startTurn(w, 'u2', 'l1')))).toBe('conflict');
    expect(store.read.sessionView('l1')?.runningTurn).toEqual({ id: 'u1', startedAt: NOW });
    expect(store.read.runningTurns({ accountId: 'a1' }).map(t => t.id)).toEqual(['u1']);
    expect(store.read.runningTurns({ projectId: 'other' })).toEqual([]);

    store.tx(w => w.endTurn('u1', { outcome: 'error', errorKind: 'process', reason: 'Crashed', costUsd: 1.5, at: NOW + 1 }));
    expect(store.read.turn('u1')).toMatchObject({ state: 'error', errorKind: 'process', reason: 'Crashed', costUsd: 1.5, endedAt: NOW + 1 });
    expect(codeOf(() => store.tx(w => w.endTurn('u1', { outcome: 'interrupted', at: NOW + 2 })))).toBe('conflict');
    expect(store.read.runningTurn('l1')).toBeNull();
    expect(store.read.lastTurn('l1')?.id).toBe('u1');
    expect(store.read.spentUsd('a1', NOW)).toBe(1.5);
    expect(store.read.spentUsd('a1', NOW + 2)).toBe(0);

    store.tx(w => w.updateSession('l1', { endedAt: NOW }));
    expect(codeOf(() => store.tx(w => startTurn(w, 'u2', 'l1')))).toBe('conflict');
  });

  it('never has two agents at work in one worktree, nor two leads in one project', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createTask(newTask('t2'));
      for (const [id, taskId] of [['s1', 't1'], ['l1', null]] as const) {
        w.createSession(newSession(id, taskId));
        startTurn(w, `u-${id}`, id);
        // Replaced while its turn is still being stopped.
        w.updateSession(id, { endedAt: NOW });
      }
      w.createSession(newSession('s2', 't1'));
      w.createSession(newSession('l2', null));
      w.createSession(newSession('other', 't2'));
    });
    const start = (sessionId: string) => codeOf(() => store.tx(w => startTurn(w, `v-${sessionId}`, sessionId)));
    expect([start('s2'), start('l2'), start('other')]).toEqual(['conflict', 'conflict', 'no error']);
    store.tx(w => { for (const id of ['u-s1', 'u-l1']) w.endTurn(id, { outcome: 'interrupted', at: NOW }); });
    expect([start('s2'), start('l2')]).toEqual(['no error', 'no error']);
  });

  it('knows what came last although the clock was set back', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null));
      startTurn(w, 'u1', 'l1');
      w.endTurn('u1', { outcome: 'ok', at: NOW });
      startTurn(w, 'u2', 'l1', [], NOW - MINUTE);
      w.endTurn('u2', { outcome: 'error', at: NOW - MINUTE });
      w.updateSession('l1', { endedAt: NOW - MINUTE });
      w.createSession(newSession('l2', null, { createdAt: NOW - MINUTE }));
      w.createMessage(newMessage('do it'));
      w.createMessage(newMessage('no, stop', { createdAt: NOW - MINUTE }));
    });
    expect(store.read.lastTurn('l1')?.id).toBe('u2');
    expect(store.read.lastLeadSession('p1')?.id).toBe('l2');
    expect(store.read.pendingMessages('p1', 'lead').map(m => m.id)).toEqual(['do it', 'no, stop']);
    expect(store.read.snapshot('p1', NOW)?.queuedMessages.map(m => m.id)).toEqual(['do it', 'no, stop']);
  });

  it('counts lead turns since the owner, a task or a resume last did something', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('l1', null));
      w.createSession(newSession('s1', 't1'));
    });
    let turn = 0;
    const leadTurn = () => store.tx(w => {
      startTurn(w, `lead${++turn}`, 'l1');
      w.endTurn(`lead${turn}`, { outcome: 'ok', at: NOW });
    });
    const count = () => store.read.leadTurnsInARow('p1');
    leadTurn();
    leadTurn();
    store.tx(w => {
      startTurn(w, 'worker', 's1');
      w.createMessage(newMessage('m1', { sender: 'task:t1' }));
    });
    expect(count()).toBe(2);
    store.tx(w => w.createMessage(newMessage('m2')));
    // All in the same millisecond, which times alone could not put in order.
    expect(count()).toBe(0);
    leadTurn();
    store.tx(w => w.createMessage(newMessage('m2')));
    expect(count()).toBe(1);
    store.tx(w => move(w, 't1', 'running'));
    expect(count()).toBe(0);
    leadTurn();
    store.tx(w => move(w, 't1', 'running'));
    expect(count()).toBe(1);
    store.tx(w => w.emit({ type: 'lead.resumed', payload: { projectId: 'p1' }, at: NOW, projectId: 'p1' }));
    expect(count()).toBe(0);
  });
});

describe('answers of roles to the Manager', () => {
  it('have a count of their own, unless something else started the turn too', () => {
    const store = seeded();
    store.tx(w => w.createSession(newSession('l1', null)));
    let turn = 0;
    const read = (...messages: Partial<NewMessage>[]) => store.tx(w => {
      const id = `lead${++turn}`;
      messages.forEach((message, i) => w.createMessage(newMessage(`${id}-${i}`, message)));
      startTurn(w, id, 'l1', messages.map((_, i) => `${id}-${i}`));
      w.endTurn(id, { outcome: 'ok', at: NOW });
    });
    const counts = () => [store.read.leadTurnsInARow('p1'), store.read.roleAnswersInARow('p1')];
    const question = { idempotencyKey: 'question:q1', sender: 'system', wakes: false } as const;
    const answer = { idempotencyKey: 'answer:q1', sender: 'role:coder', wakes: true } as const;
    read(question, answer);
    expect(counts()).toEqual([0, 1]);
    read({ ...answer, idempotencyKey: 'answer:q2' }, { sender: 'task:t1', wakes: true });
    read();
    expect(counts()).toEqual([2, 1]);
    // What it only decides for a worker counts like an answer.
    read({ idempotencyKey: 'request:a1', sender: 'system' });
    expect(counts()).toEqual([2, 2]);
    store.tx(w => w.createMessage(newMessage('owner')));
    expect(counts()).toEqual([0, 0]);
  });
});

describe('messages', () => {
  it('returns the first message for a repeated key', () => {
    const store = seeded();
    store.tx(w => w.createMessage(newMessage('m1')));
    const again = store.tx(w => w.createMessage(newMessage('m2', { idempotencyKey: 'key-m1', body: 'Other' })));
    expect(again).toMatchObject({ created: false, message: { id: 'm1', body: 'Body of m1' } });
    expect(store.read.pendingMessages('p1', 'lead')).toHaveLength(1);
    expect(codeOf(() => store.tx(w => w.createMessage(newMessage('m1', { idempotencyKey: 'new' }))))).toBe('conflict');
  });

  it('returns messages to the inbox when their turn fails, and counts the attempts', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null));
      w.createMessage(newMessage('m1'));
      w.createMessage(newMessage('m2'));
      startTurn(w, 'u1', 'l1', ['m2', 'm1']);
    });
    expect(store.read.pendingMessages('p1', 'lead')).toEqual([]);
    expect(store.tx(w => w.endTurn('u1', { outcome: 'limit', at: NOW }))).toEqual(['m1', 'm2']);
    expect(store.read.pendingMessages('p1', 'lead').map(m => [m.id, m.attempts])).toEqual([['m1', 1], ['m2', 1]]);

    store.tx(w => startTurn(w, 'u2', 'l1', ['m1']));
    expect(store.tx(w => w.endTurn('u2', { outcome: 'ok', at: NOW }))).toEqual([]);
    expect(store.read.message('m1')).toMatchObject({ deliveredTurn: 'u2', attempts: 2 });
    // Already read: the whole turn is refused, not only the message.
    expect(codeOf(() => store.tx(w => startTurn(w, 'u3', 'l1', ['m2', 'm1'])))).toBe('conflict');
    expect(store.read.turn('u3')).toBeNull();
    expect(store.read.message('m2')?.deliveredTurn).toBeNull();
  });

  it('works out when an inbox wakes its agent', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createMessage(newMessage('quiet', { sender: 'system', wakes: false, createdAt: NOW - HOUR }));
      w.createMessage(newMessage('toOwner', { sender: 'lead', recipient: 'owner' }));
    });
    const lead = () => store.read.inboxes().find(inbox => inbox.recipient === 'lead');
    expect(lead()).toEqual({ projectId: 'p1', recipient: 'lead', count: 1, wakeAt: null });
    store.tx(w => {
      w.createMessage(newMessage('w1', { sender: 'task:t1' }));
      w.createMessage(newMessage('w2', { sender: 'task:t1', createdAt: NOW + 5000 }));
    });
    expect(lead()).toMatchObject({ count: 3, wakeAt: NOW + 10_000 });
    store.tx(w => w.createMessage(newMessage('o1', { createdAt: NOW + 6000 })));
    expect(lead()?.wakeAt).toBe(NOW + 6000);
    store.tx(w => w.updateProject('p1', { leadNotBefore: NOW + MINUTE }));
    expect(lead()?.wakeAt).toBe(NOW + MINUTE);
    store.tx(w => w.createMessage(newMessage('t', { recipient: 'task:t1' })));
    expect(store.read.inboxes().find(inbox => inbox.recipient === 'task:t1')?.wakeAt).toBe(NOW);
  });
});

describe('questions and holds', () => {
  const asked = () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createTask(newTask('t2'));
      w.createSession(newSession('l1', null));
      startTurn(w, 'u1', 'l1');
      w.createQuestion({ id: 'q1', projectId: 'p1', sessionId: 'l1', turnId: 'u1', audience: 'owner', askedBy: 'lead', body: 'Which?', context: 'Both work.', options: [{ label: 'A', recommended: true }, { label: 'B', explanation: 'Slower' }], multiple: true, createdAt: NOW });
      w.createHold(newHold('h1', { kind: 'owner_question', questionId: 'q1', taskId: 't2', createdBy: 'lead' }));
      w.createHold(newHold('h2', { kind: 'owner_question', questionId: 'q1', taskId: 't1', createdBy: 'lead' }));
    });
    return store;
  };

  it('answers a question once and remembers the tasks that waited', () => {
    const store = asked();
    expect(store.read.questionView('q1')).toMatchObject({ context: 'Both work.', multiple: true, options: [{ label: 'A', recommended: true }, { label: 'B', explanation: 'Slower' }], taskIds: ['t2', 't1'], answer: null });
    expect(store.read.taskDetail('t1')?.questions.map(q => q.id)).toEqual(['q1']);
    store.tx(w => {
      w.answerQuestion('q1', 'A', NOW + 1);
      expect(w.releaseHold('h1', NOW + 1)).toBe(true);
      expect(w.releaseHold('h1', NOW + 2)).toBe(false);
    });
    expect(codeOf(() => store.tx(w => w.answerQuestion('q1', 'B', NOW + 2)))).toBe('conflict');
    expect(store.read.questionView('q1')).toMatchObject({ taskIds: ['t2', 't1'], answer: 'A', answeredAt: NOW + 1 });
    expect(store.read.openQuestions({ projectId: 'p1' })).toEqual([]);
    expect(store.read.turnQuestions('u1').map(q => q.id)).toEqual(['q1']);
    expect(store.read.hold('h1')?.releasedAt).toBe(NOW + 1);
  });

  it('enforces the rules for holds', () => {
    const store = seeded();
    const create = (more: object) => codeOf(() => store.tx(w => w.createHold(newHold('h', more))));
    expect(create({ kind: 'owner_testing', createdBy: 'lead', expiresAt: NOW })).toBe('rule_broken');
    expect(create({ kind: 'owner_testing' })).toBe('rule_broken');
    expect(create({ kind: 'lead_question' })).toBe('rule_broken');
    expect(create({ taskId: 'nope' })).toBe('not_found');
    expect(create({ kind: 'owner_testing', expiresAt: NOW })).toBe('no error');
  });

  it('includes project-wide holds for a task, and ends them at their expiry', () => {
    const store = asked();
    store.tx(w => w.createHold(newHold('all', { expiresAt: NOW + 10 })));
    const ids = (filter: object, now = NOW) => store.read.activeHolds(filter, now).map(h => h.id);
    expect(ids({ taskId: 't1' })).toEqual(['h2', 'all']);
    expect(ids({ questionId: 'q1' })).toEqual(['h1', 'h2']);
    expect(ids({ projectId: 'p1' })).toEqual(['h1', 'h2', 'all']);
    expect(ids({ taskId: 't1' }, NOW + 10)).toEqual(['h2']);
    expect(store.read.expiredHolds(NOW + 9)).toEqual([]);
    expect(store.read.expiredHolds(NOW + 10).map(h => h.id)).toEqual(['all']);
    store.tx(w => w.releaseHold('all', NOW + 10));
    expect(store.read.expiredHolds(NOW + 10)).toEqual([]);
  });
});

describe('approvals and gates', () => {
  it('binds a merge approval to its commit, and lets the first decision stand', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createApproval({ id: 'ap1', projectId: 'p1', turnId: null, taskId: 't1', title: 'Merge', detail: { kind: 'merge', headSha: SHA, recommendation: null }, createdAt: NOW });
    });
    expect(store.read.mergeApproval('t1', SHA)).toBeNull();
    expect(store.read.pendingApprovals({ taskId: 't1' })).toHaveLength(1);
    store.tx(w => {
      expect(w.resolveApproval('ap1', 'allowed', NOW + 1)).toBe(true);
      expect(w.resolveApproval('ap1', 'denied', NOW + 2)).toBe(false);
    });
    expect(store.read.mergeApproval('t1', SHA)).toMatchObject({ id: 'ap1', status: 'allowed', decidedAt: NOW + 1 });
    expect(store.read.mergeApproval('t1', SHA2)).toBeNull();

    const create = (more: object) => codeOf(() => store.tx(w => w.createApproval({ id: 'ap2', projectId: 'p1', turnId: null, taskId: 't1', title: 'x', detail: { kind: 'tool', name: 'n', input: {} }, createdAt: NOW, ...more })));
    expect(create({})).toBe('rule_broken');
    expect(create({ taskId: null, detail: { kind: 'merge', headSha: SHA, recommendation: null } })).toBe('rule_broken');
  });

  it('does not fall back on an earlier yes once the owner said no to the same commit', () => {
    const store = seeded();
    store.tx(w => w.createTask(newTask('t1')));
    const decide = (id: string, status: 'allowed' | 'denied' | 'expired', at: number) => store.tx(w => {
      w.createApproval({ id, projectId: 'p1', turnId: null, taskId: 't1', title: 'Merge', detail: { kind: 'merge', headSha: SHA, recommendation: null }, createdAt: at });
      w.resolveApproval(id, status, at);
      return w.mergeApproval('t1', SHA)?.id ?? null;
    });
    expect(decide('first', 'allowed', NOW)).toBe('first');
    expect(decide('unanswered', 'expired', NOW + 1)).toBe('first');
    expect(decide('second', 'denied', NOW + 2)).toBeNull();
    expect(decide('third', 'allowed', NOW + 3)).toBe('third');
  });

  it('only accepts exit code 0 as a pass', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      for (const id of ['g1', 'g2', 'g3']) {
        w.startGateRun({ id, taskId: 't1', phase: id === 'g3' ? 'merge' : 'verify', gate: 'test', sha: SHA, configHash: 'c', logPath: 'x.log', startedAt: NOW });
      }
    });
    const finish = (id: string, exitCode: number | null, status: 'passed' | 'failed' = 'passed') =>
      codeOf(() => store.tx(w => w.finishGateRun(id, { status, exitCode, at: NOW + 1 })));
    expect(finish('g1', 1)).toBe('rule_broken');
    expect(finish('g1', null)).toBe('rule_broken');
    expect(finish('g1', 0)).toBe('no error');
    expect(finish('g1', 1, 'failed')).toBe('conflict');
    expect(store.read.gateRun('g1')).toMatchObject({ status: 'passed', logPath: 'x.log' });
    expect(store.read.runningGateRuns().map(run => run.id)).toEqual(['g2', 'g3']);
    expect(store.read.gateRuns({ taskId: 't1', phase: 'verify', sha: SHA, configHash: 'c' }).map(run => run.id)).toEqual(['g1', 'g2']);
    expect(store.read.gateRuns({ taskId: 't1', sha: SHA2 })).toEqual([]);
    expect(store.read.taskDetail('t1')?.gateRuns[0]).not.toHaveProperty('logPath');
  });
});

describe('machine', () => {
  it('saves one setting without touching the others', () => {
    const store = open();
    expect(store.read.settings()).toEqual(DEFAULT_SETTINGS);
    store.tx(w => w.saveSettings({ general: { keepAwake: false }, machine: { programs: { git: 'C:/git.exe' } } }));
    store.tx(w => w.saveSettings({ general: { workerSlots: 2, keepAwake: undefined }, machine: { programs: { codex: 'C:/codex.exe' } } }));
    expect(store.read.settings()).toEqual({
      general: { ...DEFAULT_SETTINGS.general, workerSlots: 2, keepAwake: false },
      machine: { ...DEFAULT_SETTINGS.machine, programs: { git: 'C:/git.exe', claude: null, codex: 'C:/codex.exe', tailscale: null } },
    });
    expect(codeOf(() => store.tx(w => w.saveSettings({ general: { workerSlots: 99 } })))).toBe('invalid');
  });

  it('gives settings from before the disk limit its default, and keeps "no limit"', () => {
    const store = open();
    // What a version without that setting has stored.
    store.tx(w => w.saveSettings({ general: { workerSlots: 3, leadSlots: 1, sessionAffinityMinutes: 10, keepAwake: false } }));
    expect(store.read.settings().general).toEqual({ workerSlots: 3, leadSlots: 1, sessionAffinityMinutes: 10, keepAwake: false, diskLimitGb: DEFAULT_SETTINGS.general.diskLimitGb, commandMinutes: DEFAULT_SETTINGS.general.commandMinutes });
    store.tx(w => w.saveSettings({ general: { diskLimitGb: null } }));
    store.tx(w => w.saveSettings({ general: { keepAwake: true } }));
    expect(store.read.settings().general).toMatchObject({ workerSlots: 3, diskLimitGb: null });
  });

  it('keeps the first result of a tool call', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('l1', null));
      w.saveToolCall('l1', 'k', { id: 1 });
      w.saveToolCall('l1', 'k', { id: 2 });
      w.saveToolCall('l1', 'empty', undefined);
    });
    expect(store.read.toolCallResult('l1', 'k')).toEqual({ result: { id: 1 } });
    expect(store.read.toolCallResult('l1', 'empty')).toEqual({ result: null });
    expect(store.read.toolCallResult('l1', 'other')).toBeNull();
  });

  it('records processes and devices', () => {
    const store = open();
    const ref = { pid: 7, startedAt: 'x', marker: 'm' };
    store.tx(w => {
      w.saveProcess({ ref, owner: { kind: 'codex', accountId: 'a1' } });
      w.saveProcess({ ref: { ...ref, startedAt: 'y' }, owner: { kind: 'gate', gateRunId: 'g1' } });
      w.createDevice({ id: 'd1', name: 'Phone', kind: 'remote', tokenHash: 'h', createdAt: NOW });
      w.touchDevice('d1', NOW + 1);
    });
    expect(store.read.processes()[0]).toEqual({ ref, owner: { kind: 'codex', accountId: 'a1' } });
    store.tx(w => { w.deleteProcess(ref); w.deleteProcess(ref); });
    expect(store.read.processes().map(p => p.owner)).toEqual([{ kind: 'gate', gateRunId: 'g1' }]);

    expect(store.read.deviceByTokenHash('h')).toMatchObject({ id: 'd1', lastSeenAt: NOW + 1, revokedAt: null });
    store.tx(w => {
      expect(w.revokeDevice('d1', NOW)).toBe(true);
      expect(w.revokeDevice('d1', NOW)).toBe(false);
    });
    expect(store.read.deviceByTokenHash('h')).toBeNull();
    expect(store.read.devices()).toHaveLength(1);
  });
});

describe('what an agent has seen', () => {
  const seen = (id: string, createdAt: number) => ({ id, type: 'image/png' as const, bytes: 10, projectId: 'p1', sessionId: 'l1', createdAt });
  const withLead = () => {
    const store = seeded();
    store.tx(w => w.createSession(newSession('l1', null)));
    return store;
  };

  it('starts without skills and keeps those that are noted', () => {
    const store = withLead();
    expect(store.read.sessionView('l1')?.skills).toEqual([]);
    store.tx(w => w.updateSession('l1', { skills: ['one', 'two'] }));
    expect(store.read.sessionView('l1')?.skills).toEqual(['one', 'two']);
  });

  it('forgets pictures that are too old, then the oldest until the rest fits', () => {
    const store = withLead();
    store.tx(w => [seen('old', NOW - 5), seen('a', NOW), seen('b', NOW), seen('c', NOW + 1)].forEach(w.saveSeenPicture));
    store.tx(w => w.dropSeenPictures({ before: NOW, maxBytes: 1000 }));
    expect(store.read.pictureIds()).toEqual(['a', 'b', 'c']);
    store.tx(w => w.dropSeenPictures({ before: NOW, maxBytes: 20 }));
    expect(store.read.pictureIds()).toEqual(['b', 'c']);
    expect(store.read.seenPicture('c')).toEqual(seen('c', NOW + 1));
    store.tx(w => w.archiveProject('p1', NOW));
    expect(store.read.seenPicture('c')).toBeNull();
  });
});

describe('pictures', () => {
  const picture = (id: string) => ({ id, type: 'image/png' as const, bytes: 8 });

  it('are stored with their message or task, once, and go with a message that goes', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1', { pictures: [picture('one'), picture('two')] }));
      w.createMessage(newMessage('m1', { pictures: [picture('three')] }));
      // The same key again, such as after a lost connection.
      w.createMessage(newMessage('m1', { pictures: [picture('again')] }));
    });
    expect(store.read.taskDetail('t1')?.pictures).toEqual([picture('one'), picture('two')]);
    expect(store.read.message('m1')?.pictures).toEqual([picture('three')]);
    expect(store.read.pictureIds().toSorted()).toEqual(['one', 'three', 'two']);
    expect(store.read.pictures(['t1', 'm1']).map(({ id, taskId, messageId }) => [id, taskId, messageId])).toEqual([['one', 't1', null], ['two', 't1', null], ['three', null, 'm1']]);

    store.tx(w => w.withdrawMessage(store.read.message('m1')!.idempotencyKey));
    expect(store.read.pictureIds().toSorted()).toEqual(['one', 'two']);
  });

  it('remember which conversation has them and how often a turn with them failed', () => {
    const store = seeded();
    store.tx(w => w.createTask(newTask('t1', { pictures: [picture('one')] })));
    store.tx(w => {
      w.picturesFailed(['one']);
      w.picturesGiven(['one'], 's1');
    });
    expect(store.read.picture('one')).toMatchObject({ projectId: 'p1', givenSession: 's1', failures: 1 });
    store.tx(w => w.archiveProject('p1', NOW));
    expect(store.read.picture('one')).toBeNull();
  });

  it('of a video belong together, and its file stays for as long as one is left', () => {
    const store = seeded();
    store.tx(w => w.createSession(newSession('l1', null)));
    const sheet = (id: string, moments: number[], video = 'v1') => ({ ...picture(id), video: { id: video, durationMs: 9_000, moments } });
    const facts = { durationMs: 9_000, width: 100, height: 50, everyMs: 100 };
    const file = (id: string, createdAt: number) => ({ id, projectId: 'p1', type: 'video/mp4' as const, bytes: 5, createdAt });
    store.tx(w => {
      w.saveVideo(file('v1', NOW - 5));
      w.saveVideo(file('v2', NOW - 5));
      w.saveVideo(file('v3', NOW));
      w.describeVideo('v1', facts);
      // What came with the first message counts.
      w.describeVideo('v1', { ...facts, durationMs: 1 });
      w.createMessage(newMessage('m1', { pictures: [picture('plain'), sheet('one', [0, 500]), sheet('two', [900])] }));
      w.createTask(newTask('t1', { pictures: [sheet('copy', [0, 500])] }));
    });
    expect(store.read.message('m1')?.pictures).toEqual([picture('plain'), sheet('one', [0, 500]), sheet('two', [900])]);
    expect(store.read.videoSheets('v1').map(({ id, moments }) => [id, moments])).toEqual([['one', [0, 500]], ['two', [900]]]);
    expect(store.read.video('v1')).toEqual({ ...file('v1', NOW - 5), facts });
    expect(store.read.sessionVideos('l1')).toEqual([]);
    store.tx(w => w.startTurn({ id: 'x1', sessionId: 'l1', prompt: 'x', startedAt: NOW, messageIds: ['m1'] }));
    expect(store.read.sessionVideos('l1').map(({ id }) => id)).toEqual(['v1']);

    store.tx(w => w.dropVideos(NOW));
    expect(store.read.videoIds().toSorted()).toEqual(['v1', 'v3']);
    store.tx(w => {
      w.discardVideo('v1');
      w.discardVideo('v3');
    });
    expect(store.read.videoIds()).toEqual(['v1']);
    store.tx(w => w.archiveProject('p1', NOW));
    expect(store.read.video('v1')).toBeNull();
  });

  it('leave messages and tasks without any as they were', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createMessage(newMessage('m1'));
    });
    expect(store.read.message('m1')).not.toHaveProperty('pictures');
    expect(store.read.taskDetail('t1')).not.toHaveProperty('pictures');
  });
});
