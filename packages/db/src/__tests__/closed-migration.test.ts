import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, core, NOW, open, SHA, SHA2, tempDir } from './fixture.ts';

const STATES = ['ready', 'running', 'verifying', 'review', 'merging', 'merged', 'needs_owner', 'cancelled'] as const;
/** The version before tasks could be closed. */
const BEFORE = migrations.findIndex(({ name }) => name === 'closed tasks');

/** Every column has a value, so that one which gets lost or swapped shows. */
const taskRow = (id: string, state: string, head: string | null) => `INSERT INTO tasks
  (id, project_id, role, title, brief, acceptance, state, priority, corrective_passes, error_count, nudges, interruptions, merge_recorded, not_before,
   branch, worktree, base_sha, head_sha, submission, merge_sha, merge_base_sha, flags, handoff, wait, wait_until, progress_note, last_error, created_at, updated_at, model)
  VALUES ('${id}', 'p1', 'coder', 'Title of ${id}', 'Brief', 'Accept', '${state}', 5, 1, 2, 3, 4, ${state === 'merged' ? 1 : 0}, 6,
   'minion/${id}', 'C:/w/${id}', '${SHA}', ${head === null ? 'NULL' : `'${head}'`}, '{"turnId":"u1","summary":"S"}', '${'c'.repeat(40)}', '${'d'.repeat(40)}', '[{"kind":"protected","path":"x"}]',
   '{"goal":"g"}', '[{"code":"held","text":"t","until":null}]', 7, 'note', 'error', ${NOW}, ${NOW + 1}, 'opus');`;
const approval = (id: string, taskId: string, head: string, status: string) =>
  `INSERT INTO approvals (id, project_id, task_id, title, detail, status, created_at, decided_at)
   VALUES ('${id}', 'p1', '${taskId}', 'Merge', '{"kind":"merge","headSha":"${head}","recommendation":null}', '${status}', ${NOW}, ${status === 'pending' ? 'NULL' : NOW});`;

/** One task of each state without a commit (`same-`), one with (`own-`) and one that never got that far (`none-`). */
const DATA = [
  `INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{"found":false,"gates":[],"hash":null,"error":null}', ${NOW});
   INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at) VALUES ('a1', 'Claude', 'claude', 'subscription', 'C:/h', 'ready', 'not_applicable', 2, ${NOW});
   INSERT INTO roles (project_id, name, title, access) VALUES ('p1', 'coder', 'Coder', 'write');`,
  // Neither by name nor by time, and with a gap, so only the row numbers can give the order.
  ...STATES.toReversed().flatMap(state => [taskRow(`same-${state}`, state, SHA), taskRow(`own-${state}`, state, SHA2), taskRow(`none-${state}`, state, null)]),
  "DELETE FROM tasks WHERE id = 'none-merged';",
  `INSERT INTO task_deps VALUES ('same-ready', 'same-review'), ('own-ready', 'own-merged'), ('own-ready', 'same-review');
   INSERT INTO sessions (id, project_id, task_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 'same-review', 'coder', 'a1', 'One', ${NOW});
   INSERT INTO turns (id, session_id, prompt, state, started_at, ended_at) VALUES ('u1', 's1', 'Go', 'ok', ${NOW}, ${NOW});
   INSERT INTO messages (id, idempotency_key, project_id, task_id, sender, recipient, body, wakes, created_at) VALUES ('m1', 'k1', 'p1', 'own-review', 'system', 'lead', 'Hi', 1, ${NOW});
   INSERT INTO holds (id, project_id, task_id, kind, created_by, reason, created_at) VALUES ('h1', 'p1', 'same-verifying', 'owner_paused', 'owner', 'Wait', ${NOW});
   INSERT INTO gate_runs (id, task_id, phase, gate, commit_sha, config_hash, status, exit_code, log_path, started_at, ended_at) VALUES ('g1', 'same-review', 'verify', 'test', '${SHA}', 'h', 'passed', 0, 'C:/l', ${NOW}, ${NOW});`,
  approval('open-same', 'same-review', SHA, 'pending'),
  approval('open-own', 'own-review', SHA2, 'pending'),
  approval('open-merging', 'same-merging', SHA, 'pending'),
  approval('denied-same', 'same-review', SHA, 'denied'),
].join('\n');

const before = (): string => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  try {
    migrate(db, migrations.slice(0, BEFORE));
    db.exec(DATA);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
  return path;
};
/** This update alone, so that what later ones change doesn't show here. */
const update = (path: string): void => inspect(path, db => migrate(db, migrations.slice(0, BEFORE + 1)));
const inspect = <T>(path: string, look: (db: Database.Database) => T): T => {
  const db = new Database(path);
  try {
    return look(db);
  } finally {
    db.close();
  }
};
type Row = Record<string, unknown>;
const rowsOf = (path: string, table: string): Row[] => inspect(path, db => db.prepare<[], Row>(`SELECT rowid AS row, * FROM ${table} ORDER BY rowid`).all());
const migrated = (): string => {
  const path = before();
  open(path).close();
  return path;
};

describe('the update that lets tasks be closed', () => {
  it('takes the commit only from open tasks that have none of their own, and keeps everything else', () => {
    const path = before();
    const old = rowsOf(path, 'tasks');
    update(path);
    const cleared = ['ready', 'running', 'verifying', 'review', 'needs_owner'].map(state => `same-${state}`);
    // One in review is checked again, because only that tells the Manager about it.
    const next = ({ state }: Row) => (state === 'review' ? 'verifying' : state);
    expect(rowsOf(path, 'tasks')).toEqual(old.map(row => (cleared.includes(row.id as string) ? { ...row, head_sha: null, state: next(row) } : row)));
    expect(old).toHaveLength(3 * STATES.length - 1);
  });

  it('keeps every row that refers to a task, and every index, trigger and column', () => {
    const path = before();
    const tables = ['task_deps', 'sessions', 'turns', 'messages', 'holds', 'gate_runs'];
    const old = tables.map(table => rowsOf(path, table));
    const shape = (from: string) =>
      inspect(from, db => ({
        columns: db.pragma('table_xinfo(tasks)'),
        keys: db.pragma('foreign_key_list(tasks)'),
        others: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name <> 'tasks' ORDER BY type, name").all(),
      }));
    const oldShape = shape(path);
    update(path);
    expect(tables.map(table => rowsOf(path, table))).toEqual(old);
    expect(shape(path)).toEqual(oldShape);
    expect(inspect(path, db => db.pragma('foreign_key_check'))).toEqual([]);
    expect(inspect(path, db => db.pragma('integrity_check'))).toEqual([{ integrity_check: 'ok' }]);
  });

  it('ends the open requests to merge nothing, and no others', () => {
    const status = Object.fromEntries(rowsOf(migrated(), 'approvals').map(row => [row.id, [row.status, row.decided_at !== null]]));
    expect(status).toEqual({ 'open-same': ['expired', true], 'open-own': ['pending', false], 'open-merging': ['pending', false], 'denied-same': ['denied', true] });
  });

  it('knows the new state, still refuses unknown ones, and deletes with a task what belongs to it', () => {
    const path = migrated();
    const store = open(path);
    store.tx(w => w.applyTransition('same-review', 'verifying', core('closed'), NOW));
    expect(store.read.task('same-review')).toMatchObject({ state: 'closed', headSha: null, model: 'opus' });
    expect(store.read.task('own-ready')?.dependsOn).toEqual(['own-merged', 'same-review']);
    store.close();
    inspect(path, db => {
      expect(codeOf(() => db.exec("UPDATE tasks SET state = 'done' WHERE id = 'own-ready'"))).toContain('CHECK');
      expect(codeOf(() => db.exec("UPDATE tasks SET project_id = 'nope' WHERE id = 'own-ready'"))).toContain('FOREIGNKEY');
      db.exec("DELETE FROM tasks WHERE id = 'same-review'");
    });
    expect([rowsOf(path, 'gate_runs'), rowsOf(path, 'sessions'), rowsOf(path, 'task_deps').length]).toEqual([[], [], 1]);
  });
});
