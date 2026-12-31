import { statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { eventSchemas, overviewSchema, projectSnapshotSchema } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, NOW, open, tempDir } from './fixture.ts';

const CONFIG = '{"found":false,"gates":[],"hash":null,"error":null}';
const oldRole = (model: string | null, bindings: { accountId: string; rank: number }[]) =>
  ({ projectId: 'p1', name: 'coder', title: 'Coder', access: 'write', instructions: '', model, bindings });

/**
 * As version 1 left it. The roles are in an order that is neither that of their names nor that of
 * their projects, and the deleted one leaves a gap that shows whether they keep their row numbers.
 */
const DATA = `
INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES
  ('p1', 'Shop', 'C:/code/shop', 30, '${CONFIG}', ${NOW}), ('p2', 'Old', 'C:/code/old', 30, '${CONFIG}', ${NOW});
UPDATE projects SET archived_at = ${NOW} WHERE id = 'p2';
INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at) VALUES
  ('claude', 'Claude', 'claude', 'subscription', 'C:/homes/1', 'ready', 'not_applicable', 2, ${NOW}),
  ('key', 'Claude key', 'claude', 'api_key', 'C:/homes/2', 'ready', 'not_applicable', 2, ${NOW}),
  ('codex', 'Codex', 'codex', 'subscription', 'C:/homes/3', 'ready', 'ready', 2, ${NOW});
INSERT INTO roles (project_id, name, title, access, instructions, model) VALUES
  ('p1', 'lead', 'Manager', 'read', 'Plan', 'opus'),
  ('p1', 'writer', 'Writer', 'write', '', 'x'),
  ('p2', 'coder', 'Coder', 'write', '', 'Claude-Sonnet-5'),
  ('p1', 'tester', 'Tester', 'write', 'Test', 'gpt-5-codex'),
  ('p1', 'coder', 'Coder', 'write', '', 'claude-opus-5'),
  ('p1', 'artist', 'Artist', 'write', '', NULL),
  ('p1', 'builder', 'Builder', 'write', '', 'haiku');
DELETE FROM roles WHERE name = 'writer';
INSERT INTO role_bindings (project_id, role, provider, auth, account_id, rank) VALUES
  ('p1', 'lead', 'claude', 'subscription', 'claude', 0),
  ('p2', 'coder', 'codex', 'subscription', 'codex', 0), ('p2', 'coder', 'claude', 'subscription', 'claude', 1),
  ('p1', 'tester', 'claude', 'subscription', 'claude', 0), ('p1', 'tester', 'codex', 'subscription', 'codex', 1),
  ('p1', 'coder', 'codex', 'subscription', 'codex', 2), ('p1', 'coder', 'claude', 'subscription', 'claude', 0), ('p1', 'coder', 'claude', 'api_key', 'key', 1),
  ('p1', 'artist', 'claude', 'subscription', 'claude', 0);
INSERT INTO tasks (id, project_id, role, title, brief, acceptance, created_at, updated_at) VALUES
  ('t1', 'p1', 'coder', 'One', 'B', 'A', ${NOW}, ${NOW}), ('t2', 'p1', 'coder', 'Two', 'B', 'A', ${NOW}, ${NOW});
INSERT INTO task_deps VALUES ('t2', 't1');
INSERT INTO sessions (id, project_id, task_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 't1', 'coder', 'claude', 'One', ${NOW});
INSERT INTO turns (id, session_id, prompt, state, started_at, ended_at) VALUES ('u1', 's1', 'Go', 'ok', ${NOW}, ${NOW});
INSERT INTO start_failures (account_id, model, signature, count, reason, blocked, failed_at) VALUES
  ('claude', 'gpt-5-codex', 's', 3, 'Unknown model', 1, ${NOW}),
  ('claude', 'opus', 's', 3, 'No access', 1, ${NOW}),
  ('claude', NULL, 's', 3, 'No program', 1, ${NOW}),
  ('codex', 'claude-opus-5', 's', 3, 'Unknown model', 1, ${NOW});
INSERT INTO events (project_id, type, payload, created_at) VALUES
  ('p1', 'roles.updated', '${JSON.stringify({ projectId: 'p1', roles: [oldRole('opus', [{ accountId: 'claude', rank: 0 }])] })}', ${NOW}),
  ('p1', 'project.removed', '{"projectId":"p2"}', ${NOW});
`;

const versionOne = (): string => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  try {
    migrate(db, migrations.slice(0, 1));
    db.exec(DATA);
    // As the store writes it. Without the right file the store would claim a new epoch anyway.
    const { ino, birthtimeNs } = statSync(path, { bigint: true });
    db.prepare("INSERT INTO meta VALUES ('epoch', 'old-epoch'), ('file', ?)").run(`${ino}:${birthtimeNs}`);
    // Data that version 1 itself would refuse proves nothing.
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
  return path;
};
const inspect = <T>(path: string, look: (db: Database.Database) => T): T => {
  const db = new Database(path);
  try {
    return look(db);
  } finally {
    db.close();
  }
};
const tableOf = (path: string, table: string) =>
  inspect(path, db => db.prepare<[], Record<string, unknown>>(`SELECT rowid AS row, * FROM ${table} ORDER BY rowid`).all());

describe('the update of a version 1 database', () => {
  it('gives the model of a role to those of its accounts whose provider can know it', () => {
    const store = open(versionOne());
    const models = (projectId: string) =>
      Object.fromEntries(store.read.roles(projectId).map(role => [role.name, Object.fromEntries(role.bindings.map(b => [b.accountId, b.model]))]));
    expect(models('p1')).toEqual({
      lead: { claude: 'opus' },
      tester: { claude: null, codex: 'gpt-5-codex' },
      coder: { claude: 'claude-opus-5', key: 'claude-opus-5', codex: null },
      artist: { claude: null },
      builder: {},
    });
    // A removed project comes back with its roles when it is added again.
    expect(models('p2')).toEqual({ coder: { codex: null, claude: 'Claude-Sonnet-5' } });
  });

  it('keeps every other row, and roles and their accounts in order', () => {
    const path = versionOne();
    const tables = ['projects', 'accounts', 'roles', 'role_bindings', 'tasks', 'task_deps', 'sessions', 'turns', 'events'];
    const before = Object.fromEntries(tables.map(table => [table, tableOf(path, table)]));
    const store = open(path);
    expect(store.read.roles('p1').map(role => role.name)).toEqual(['lead', 'tester', 'coder', 'artist', 'builder']);
    expect(store.read.role('p1', 'coder')?.bindings.map(b => b.accountId)).toEqual(['claude', 'key', 'codex']);
    expect(store.read.task('t2')).toMatchObject({ dependsOn: ['t1'], model: null, kind: 'change' });
    expect(store.read.accounts().map(account => account.models)).toEqual([[], [], []]);
    store.close();

    // Full access has become the approval mode.
    const withoutModels = (rows: Record<string, unknown>[] = []) => rows.map(({ model: _, models: __, full_access: ___, ...row }) => row);
    for (const table of tables) {
      const old = withoutModels(before[table]);
      // Later updates add columns of their own.
      const known = tableOf(path, table).map((row, index) => Object.fromEntries(Object.keys(old[index] ?? row).map(column => [column, row[column]])));
      expect(known, table).toEqual(old);
    }
  });

  it('opens a conversation from before skills were noted', () => {
    expect(open(versionOne()).read.sessionView('s1')).toMatchObject({ title: 'One', skills: [] });
  });

  it('forgets failed starts with a model of the other provider, and only those', () => {
    const { read } = open(versionOne());
    expect(read.accountView('claude')?.blocked).toEqual([{ model: 'opus', reason: 'No access' }, { model: null, reason: 'No program' }]);
    expect(read.accountView('codex')?.blocked).toEqual([]);
  });

  it('still refers to the right rows, so deleting works as before', () => {
    const path = versionOne();
    const store = open(path);
    store.tx(w => {
      w.deleteRole('p1', 'tester');
      w.removeAccount('codex', NOW);
    });
    expect(tableOf(path, 'role_bindings').map(row => [row.project_id, row.role, row.account_id])).toEqual([
      ['p1', 'lead', 'claude'], ['p2', 'coder', 'claude'], ['p1', 'coder', 'claude'], ['p1', 'coder', 'key'], ['p1', 'artist', 'claude'],
    ]);
    const bindings = [{ accountId: 'claude', rank: 0, model: 'auto' }];
    store.tx(w => w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings }));
    expect(store.read.role('p1', 'coder')?.bindings).toEqual(bindings);
    expect(inspect(path, db => db.pragma('foreign_key_check'))).toEqual([]);
    expect(codeOf(() => inspect(path, db => db.exec("INSERT INTO role_bindings (project_id, role, provider, auth, account_id, rank) VALUES ('p1', 'nope', 'claude', 'subscription', 'claude', 0)")))).toContain('FOREIGNKEY');
  });

  it('makes every page load again, because stored events have the old shape', () => {
    const path = versionOne();
    const store = open(path);
    const [old] = store.read.events(0, 1);
    expect(eventSchemas['roles.updated'].safeParse(old?.payload).success).toBe(false);
    expect(store.epoch).not.toBe('old-epoch');
    // What a page then loads is complete and starts after the old events.
    const overview = overviewSchema.parse(store.read.overview(NOW));
    expect(overview).toMatchObject({ epoch: store.epoch, seq: 2 });
    expect(projectSnapshotSchema.parse(store.read.snapshot('p1', NOW))).toMatchObject({ epoch: store.epoch, seq: 2 });
    store.close();

    // Only the update does that, not every start.
    const again = open(path);
    expect(again.epoch).toBe(store.epoch);
    expect(again.read.role('p1', 'lead')?.bindings).toEqual([{ accountId: 'claude', rank: 0, model: 'opus' }]);
  });
});
