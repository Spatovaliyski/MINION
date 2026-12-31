import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, NOW, open, SHA, SHA2, tempDir } from './fixture.ts';

const STATES = ['ready', 'running', 'verifying', 'review', 'merging', 'merged', 'needs_owner', 'cancelled', 'closed'] as const;
/** The version before tasks could end in a report. */
const BEFORE = migrations.findIndex(({ name }) => name === 'report tasks');

/** Every column has a value, so that one which gets lost or swapped shows. Only a closed task has no commit. */
const taskRow = (state: string) => `INSERT INTO tasks
  (id, project_id, role, title, brief, acceptance, state, priority, corrective_passes, error_count, nudges, interruptions, merge_recorded, not_before,
   branch, worktree, base_sha, head_sha, submission, merge_sha, merge_base_sha, flags, handoff, wait, wait_until, progress_note, last_error, created_at, updated_at, model)
  VALUES ('${state}', 'p1', 'coder', 'Title of ${state}', 'Brief', 'Accept', '${state}', 5, 1, 2, 3, 4, ${state === 'merged' ? 1 : 0}, 6,
   'minion/${state}', 'C:/w/${state}', '${SHA}', ${state === 'closed' ? 'NULL' : `'${SHA2}'`}, '{"turnId":"u1","summary":"S"}', '${'c'.repeat(40)}', '${'d'.repeat(40)}', '[{"kind":"protected","path":"x"}]',
   '{"goal":"g"}', '[{"code":"held","text":"t","until":null}]', 7, 'note', 'error', ${NOW}, ${NOW + 1}, 'opus');`;

const DATA = [
  `INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{"found":false,"gates":[],"hash":null,"error":null}', ${NOW});
   INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at) VALUES ('a1', 'Claude', 'claude', 'subscription', 'C:/h', 'ready', 'not_applicable', 2, ${NOW});
   INSERT INTO roles (project_id, name, title, access) VALUES ('p1', 'coder', 'Coder', 'write');`,
  // Neither by name nor by time, and with a gap, so only the row numbers can give the order.
  ...STATES.toReversed().map(taskRow),
  "DELETE FROM tasks WHERE id = 'merging';",
  `INSERT INTO task_deps VALUES ('ready', 'closed'), ('running', 'merged');
   INSERT INTO sessions (id, project_id, task_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 'review', 'coder', 'a1', 'One', ${NOW});
   INSERT INTO messages (id, idempotency_key, project_id, task_id, sender, recipient, body, wakes, created_at) VALUES ('m1', 'k1', 'p1', 'review', 'system', 'lead', 'Hi', 1, ${NOW});
   INSERT INTO holds (id, project_id, task_id, kind, created_by, reason, created_at) VALUES ('h1', 'p1', 'ready', 'owner_paused', 'owner', 'Wait', ${NOW});`,
].join('\n');

const inspect = <T>(path: string, look: (db: Database.Database) => T): T => {
  const db = new Database(path);
  try {
    return look(db);
  } finally {
    db.close();
  }
};
const before = (): string => {
  const path = join(tempDir(), 'old.db');
  inspect(path, db => {
    migrate(db, migrations.slice(0, BEFORE));
    db.exec(DATA);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
  return path;
};
const update = (path: string) => inspect(path, db => migrate(db, migrations.slice(0, BEFORE + 1)));
type Row = Record<string, unknown>;
const rowsOf = (path: string, table: string): Row[] => inspect(path, db => db.prepare<[], Row>(`SELECT rowid AS row, * FROM ${table} ORDER BY rowid`).all());

describe('the update that lets tasks end in a report', () => {
  it('makes every task there is a change, and keeps everything else of it', () => {
    const path = before();
    const old = rowsOf(path, 'tasks');
    update(path);
    expect(old).toHaveLength(STATES.length - 1);
    expect(rowsOf(path, 'tasks')).toEqual(old.map(row => ({ ...row, kind: 'change' })));
  });

  it('keeps every row that refers to a task, and every index, trigger and column', () => {
    const path = before();
    const tables = ['task_deps', 'sessions', 'messages', 'holds'];
    const shape = () =>
      inspect(path, db => ({
        columns: (db.pragma('table_xinfo(tasks)') as Row[]).filter(({ name }) => name !== 'kind').map(({ cid: _, ...column }) => column),
        keys: db.pragma('foreign_key_list(tasks)'),
        others: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name <> 'tasks' ORDER BY type, name").all(),
      }));
    const old = { rows: tables.map(table => rowsOf(path, table)), shape: shape() };
    update(path);
    expect({ rows: tables.map(table => rowsOf(path, table)), shape: shape() }).toEqual(old);
    expect(inspect(path, db => [db.pragma('foreign_key_check'), db.pragma('integrity_check')])).toEqual([[], [{ integrity_check: 'ok' }]]);
  });

  it('keeps each kind to its own ends, and a report without a branch, folder or commit', () => {
    const path = before();
    open(path).close();
    const refused = (sql: string) => inspect(path, db => codeOf(() => db.exec(sql)));
    const report = (state: string, more = '') => `INSERT INTO tasks (id, project_id, role, kind, title, brief, acceptance, state, created_at, updated_at) VALUES ('r', 'p1', 'coder', 'report', 'T', 'B', 'A', '${state}', 1, 1);${more}`;
    for (const state of ['verifying', 'merging', 'merged', 'closed']) expect(refused(report(state))).toContain('CHECK');
    expect(refused("UPDATE tasks SET state = 'accepted' WHERE id = 'review'")).toContain('CHECK');
    expect(refused("UPDATE tasks SET kind = 'other' WHERE id = 'review'")).toContain('CHECK');
    expect(refused(report('review'))).toBe('no error');
    for (const column of ['branch', 'worktree', 'head_sha']) expect(refused(`UPDATE tasks SET ${column} = 'x' WHERE id = 'r'`)).toContain('CHECK');
    expect(refused("UPDATE tasks SET state = 'accepted' WHERE id = 'r'")).toBe('no error');
  });
});
