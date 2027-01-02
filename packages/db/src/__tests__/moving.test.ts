import { expect, it } from 'vitest';
import { handoverRowSchema, type Arrival, type HandoverRow, type Store } from '@orc/contracts';
import { begin, codeOf, move, newAccount, newHold, newNote, newProject, newSession, newTask, NOW, open, say, seeded, SHA, SHA2, text } from './fixture.ts';

const KEY = 'c'.repeat(64);

/** All rows of `p1`, as they arrive: through JSON and the schema. */
const leave = (store: Store, keys: Record<string, string> = { a1: KEY }): HandoverRow[] => {
  const rows: HandoverRow[] = [];
  store.read.departing(
    'p1',
    { to: 'new', at: NOW + 50, handoffs: new Map(), accountKeyOf: ({ id }) => keys[id] ?? null, hasPicture: () => true, hasLog: () => true },
    row => rows.push(handoverRowSchema.parse(JSON.parse(JSON.stringify(row)))),
  );
  return rows;
};
const arrival = (more: Partial<Arrival> = {}): Arrival => {
  let made = 0;
  return {
    projectId: 'p1', machineId: 'old', epoch: 2, name: 'Arrived', rootPath: 'D:/arrived', config: { found: false, gates: [], hash: null, error: null }, at: NOW + 99,
    newId: () => `new${++made}`, accountOf: key => (key === KEY ? 'mine' : null), pictureOf: id => `here-${id}`, runOf: id => ({ id: `run-${id}`, logPath: `D:/logs/run-${id}` }), ...more,
  };
};
/** Another computer, with a project and an account of its own. */
const elsewhere = (): Store => {
  const store = open();
  store.tx(w => {
    w.createProject(newProject('own'));
    w.createAccount(newAccount('mine'));
    w.pairMachine({ id: 'old', name: 'Old', pin: 'pin', publicKey: 'key', addresses: [], system: 'macos', version: '1', pairedAt: NOW });
  });
  return store;
};

/** With everything that the importer must set itself. */
const filled = (): Store => {
  const store = seeded();
  store.tx(w => {
    w.createProject(newProject('p2'));
    w.saveRole('p2', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [] });
    w.updateProject('p1', { mergePolicy: 'auto', rules: 'Be kind', agentTodos: false });
    w.createTask(newTask('made'));
    w.createTask(newTask('plain', { dependsOn: ['made'] }));
    w.createTask(newTask('over'));
    w.createTask(newTask('theirs', { projectId: 'p2' }));
    for (const id of ['made', 'over']) w.updateTask(id, { branch: `minion/${id}`, baseSha: SHA, headSha: SHA2, worktree: `C:/work/${id}` }, NOW);
    w.createSession(newSession('chat', null));
    say(w, 'hello', { sessionId: 'chat' });
    begin(w, 'turn', 'chat', ['hello']);
    text(w, 'chat', 'turn', '1', 'Hi', true);
    w.endTurn('turn', { outcome: 'ok', at: NOW + 9 });
    w.updateSession('chat', { todo: { turnId: 'turn', steps: [{ text: 'Read', state: 'open' }] } });
    w.createHold(newHold('hold', { taskId: 'made' }));
    w.createNote(newNote('kept'));
    w.createNote(newNote('proposed', { approved: false, author: { by: 'agent', role: 'coder', taskId: 'made', projectId: 'p1', machineId: 'helper' } }));
    w.createApproval({ id: 'yes', projectId: 'p1', turnId: null, taskId: 'made', title: 'x', detail: { kind: 'merge', headSha: SHA2, recommendation: null }, createdAt: NOW });
    move(w, 'over', 'cancelled');
    move(w, 'made', 'running');
    w.updateTask('plain', { backlog: true }, NOW);
    w.updateTask('over', { clearedAt: NOW + 3 }, NOW);
  });
  return store;
};

it('brings the board and the chats, and sets itself whatever could be believed or run', () => {
  const there = elsewhere();
  there.tx(w => w.importProject(leave(filled()), arrival()));
  const { read } = there;
  expect(['made', 'plain', 'over'].map(id => [read.task(id)?.backlog, read.task(id)?.clearedAt])).toEqual([[false, null], [true, null], [false, NOW + 3]]);
  expect(read.project('p1')).toMatchObject({
    name: 'Arrived', rootPath: 'D:/arrived', rules: 'Be kind', agentTodos: false, mergePolicy: 'manual', pushPolicy: 'ask', approvalMode: 'ask', copyFiles: [], mainState: 'arrived', mainMachineId: 'old', mainEpoch: 2,
  });
  // Work with commits waits for the owner. What has none has nothing to look at.
  expect(read.task('made')).toMatchObject({ state: 'ready', headSha: SHA2, worktree: null, fromHelper: true, makers: ['old'], mergeRecorded: false });
  expect(read.task('plain')).toMatchObject({ dependsOn: ['made'], fromHelper: false, makers: [] });
  expect(read.task('over')).toMatchObject({ state: 'cancelled', fromHelper: false });
  expect(read.session('chat')).toMatchObject({ accountId: 'mine', endedAt: NOW + 50, todo: { turnId: 'turn', steps: [{ text: 'Read', state: 'open' }] } });
  expect(read.events(0, 100).filter(({ projectId }) => projectId === 'p1').map(({ type }) => type)).toEqual(['message.created', 'turn.started', 'turn.text']);
  expect(read.activeHolds({ taskId: 'made' }, NOW)).toHaveLength(1);
  expect(read.notes('p1').map(({ id }) => id)).toEqual(['kept']);
  expect(read.pendingApprovals({ projectId: 'p1' })).toEqual([]);
  // Nothing of another project, on either side.
  expect(read.task('theirs')).toBeNull();
  expect(read.project('p2')).toBeNull();
  expect(read.project('own')).not.toBeNull();
});

it('takes the place of an older copy and never lowers the number of a run', () => {
  const store = filled();
  store.tx(w => {
    w.pairMachine({ id: 'old', name: 'Old', pin: 'pin', publicKey: 'key', addresses: [], system: 'macos', version: '1', pairedAt: NOW });
    w.updateTask('made', { runEpoch: 7 }, NOW);
  });
  const rows = leave(store).filter(row => row.row !== 'note');
  const bring = () => store.tx(w => w.importProject(rows, arrival({ accountOf: () => 'a1' })));
  // Never over one that this computer decides about.
  expect(codeOf(bring)).toBe('conflict');
  store.tx(w => w.setProjectMain('p1', { state: 'elsewhere', machineId: 'old', epoch: 1 }));
  bring();
  expect(store.read.task('made')!.runEpoch).toBe(8);
  expect(store.read.notes('p1')).toEqual([]);
  expect(store.read.task('theirs')).not.toBeNull();
});

it('takes along where tasks run only as far as it makes sense on the new main', () => {
  const from = (runsOn: 'here' | 'helpers') => {
    const store = filled();
    store.tx(w => {
      for (const id of ['new', 'third']) w.pairMachine({ id, name: id, pin: id, publicKey: id, addresses: [], system: 'macos', version: '1', pairedAt: NOW });
      w.setProjectHelpers('p1', ['new', 'third'].map(machineId => ({ machineId, sendIgnoredFiles: false })), NOW);
      w.updateProject('p1', { runsOn });
      for (const [id, place] of [['made', 'here'], ['plain', 'new'], ['over', 'third']] as const) w.updateTask(id, { runsOn: place }, NOW);
    });
    return store;
  };
  const arrived = (store: Store) => {
    const there = elsewhere();
    there.tx(w => w.importProject(leave(store), arrival()));
    return [there.read.project('p1')!.runsOn, ...['made', 'plain', 'over'].map(id => there.read.task(id)!.runsOn)];
  };
  expect(arrived(from('here'))).toEqual(['here', null, 'here', null]);
  const old = from('helpers');
  expect(JSON.stringify(leave(old))).not.toContain('third');
  expect(arrived(old)).toEqual(['auto', null, 'here', null]);
  // And the copy that stays asks for no helper either, should the project come back.
  old.tx(w => w.releaseHelpers('p1', 1, NOW));
  expect([old.read.project('p1')!.runsOn, ...['made', 'plain', 'over'].map(id => old.read.task(id)!.runsOn)]).toEqual(['auto', 'here', null, null]);
});

it('leaves an account out that nobody has here, and stores nothing when one row does not fit', () => {
  const there = elsewhere();
  const rows = leave(filled());
  expect(codeOf(() => there.tx(w => w.importProject(rows.filter(row => row.row !== 'role'), arrival())))).toBe('invalid');
  expect(there.read.project('p1')).toBeNull();
  there.tx(w => w.importProject(rows, arrival({ accountOf: () => null })));
  expect(there.read.roles('p1').every(({ bindings }) => bindings.length === 0)).toBe(true);
  expect(there.read.account(there.read.session('chat')!.accountId)?.removedAt).not.toBeNull();
});
