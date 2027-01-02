import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { projectViewSchema, taskViewSchema } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, NOW, open, SHA, SHA2, tempDir } from './fixture.ts';

/** The version before other computers could be linked. */
const BEFORE = migrations.findIndex(({ name }) => name === 'linked machines');
/** Tables this update adds to or makes anew. */
const TABLES = ['projects', 'tasks', 'turns', 'gate_runs', 'approvals', 'notes'];

const DATA = `
  INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{"found":false,"gates":[],"hash":null,"error":null}', ${NOW});
  INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at) VALUES ('a1', 'Claude', 'claude', 'subscription', 'C:/h', 'ready', 'not_applicable', 2, ${NOW});
  INSERT INTO roles (project_id, name, title, access) VALUES ('p1', 'lead', 'Manager', 'read'), ('p1', 'coder', 'Coder', 'write');
  INSERT INTO tasks (id, project_id, role, title, brief, acceptance, state, branch, base_sha, head_sha, submission, created_at, updated_at)
    VALUES ('t1', 'p1', 'coder', 'One', 'Brief', 'Accept', 'review', 'minion/t1', '${SHA}', '${SHA2}', '{"turnId":"u1","summary":"S"}', ${NOW}, ${NOW});
  INSERT INTO sessions (id, project_id, task_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 't1', 'coder', 'a1', 'One', ${NOW});
  INSERT INTO turns (id, session_id, prompt, state, started_at, ended_at) VALUES ('u1', 's1', 'Go', 'ok', 1, 2);
  INSERT INTO gate_runs (id, task_id, phase, gate, commit_sha, config_hash, status, exit_code, started_at, ended_at, log_path)
    VALUES ('g1', 't1', 'verify', 'test', '${SHA2}', 'c', 'passed', 0, 1, 2, 'x');
  INSERT INTO approvals (id, project_id, turn_id, task_id, title, detail, status, created_at) VALUES ('ask', 'p1', 'u1', 't1', 'Run it', '{"kind":"command"}', 'pending', 1);
  INSERT INTO approvals (id, project_id, task_id, title, detail, status, created_at) VALUES ('merge', 'p1', 't1', 'Merge', '{"kind":"merge","headSha":"${SHA2}"}', 'pending', 2);
  INSERT INTO notes (id, project_id, text, author, pinned, approved, created_at, updated_at) VALUES
    ('gone', 'p1', 'x', '{"by":"owner"}', 0, 1, 1, 1),
    ('zebra', 'p1', 'Of the project', '{"by":"agent","role":"coder","projectId":"p1","taskId":"t1"}', 1, 1, 9, 9),
    ('apple', NULL, 'For all', '{"by":"agent","role":"coder","projectId":"p1","taskId":null}', 0, 0, 8, 8),
    ('mine', NULL, 'Mine', '{"by":"owner"}', 0, 1, 7, 7);
  DELETE FROM notes WHERE id = 'gone';
  INSERT INTO settings VALUES ('machine', '{"programs":{},"allowedHosts":["pc.example"],"homeNetwork":true}');`;

const inspect = <T>(path: string, look: (db: Database.Database) => T): T => {
  const db = new Database(path);
  try {
    db.pragma('foreign_keys = ON');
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
type Row = Record<string, unknown>;
const rowsOf = (path: string, table: string): Row[] => inspect(path, db => db.prepare<[], Row>(`SELECT rowid AS row, * FROM ${table} ORDER BY rowid`).all());

describe('the update for linked computers', () => {
  it('keeps every row, and everything there is belongs to this computer', () => {
    const path = before();
    const old = TABLES.map(table => rowsOf(path, table));
    open(path).close();
    const added: Record<string, Row> = {
      // The last ones of these come from later updates, which `open` makes as well.
      projects: { main_state: 'here', main_machine_id: null, main_epoch: 1, helper_gates: null, fresh_review: 0, agent_todos: 1, runs_on: 'auto' },
      tasks: { machine_id: null, run_epoch: 0, from_helper: 0, setbacks: '{}', state_since: NOW, merge_yes: null, takes_back: null, conflicts: 0, facts: null, conflict: null, bringing: null, backlog: 0, cleared_at: null, runs_on: null },
      turns: { machine_id: null, first_output_at: null, tool_use: '{}' },
      gate_runs: { machine_id: null },
      approvals: { machine_id: null, lead: null, owner_until: null, unanswered: 0 },
      // A note counts as used on the day of the update.
      notes: { files: '[]', is_outdated: 0, used_at: expect.toSatisfy((at: number) => Math.abs(Date.now() - at) < 60_000), retired_at: null },
    };
    expect(TABLES.map(table => rowsOf(path, table))).toEqual(old.map((rows, index) => rows.map(row => ({ ...row, ...added[TABLES[index]!] }))));
    expect(inspect(path, db => [db.pragma('foreign_key_check'), db.pragma('integrity_check')])).toEqual([[], [{ integrity_check: 'ok' }]]);
    expect(inspect(path, db => db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'ix_notes_project'").get())).toBeDefined();
  });

  it('shows old work as before, without a word about other computers', () => {
    const path = before();
    const { read } = open(path);
    const project = projectViewSchema.parse(read.projectView('p1'));
    for (const key of ['main', 'helpers', 'helperGates']) expect(project).not.toHaveProperty(key);
    const task = taskViewSchema.parse(read.taskView('t1'));
    for (const key of ['machineId', 'makers']) expect(task).not.toHaveProperty(key);
    expect(read.pendingApprovals({ projectId: 'p1' }).map(approval => 'machineId' in approval)).toEqual([false, false]);
    expect(read.gateRuns({ taskId: 't1' }).map(run => 'machineId' in run)).toEqual([false]);
    expect(read.notes('p1').map(note => note.id)).toEqual(['zebra']);
    expect(read.machines()).toEqual([]);
  });

  it('leaves linking off, also where the home network was on', () => {
    expect(open(before()).read.settings().machine).toMatchObject({ allowedHosts: ['pc.example'], homeNetwork: true, link: false });
  });

  it('lets a note wait in its project only when a helper wrote it', () => {
    const path = before();
    open(path).close();
    const note = (id: string, project: string | null, author: object, approved = 0) =>
      inspect(path, db =>
        codeOf(() =>
          db.prepare('INSERT INTO notes (id, project_id, text, author, pinned, approved, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, 1, 1)').run(id, project, 'x', JSON.stringify(author), approved),
        ),
      );
    const agent = { by: 'agent', role: 'coder', projectId: 'p1', taskId: null };
    expect(note('n1', 'p1', { ...agent, machineId: 'm1' })).toBe('no error');
    expect(note('n2', null, agent)).toBe('no error');
    expect(note('n3', 'p1', agent)).toBe('SQLITE_CONSTRAINT_CHECK');
    expect(note('n4', 'p1', { by: 'owner', machineId: 'm1' })).toBe('SQLITE_CONSTRAINT_CHECK');
    expect(note('n5', null, {})).toBe('SQLITE_CONSTRAINT_CHECK');
  });

  it('keeps the rules that no code may miss', () => {
    const path = before();
    open(path).close();
    const code = (sql: string) => inspect(path, db => codeOf(() => db.exec(sql)));
    const CHECK = 'SQLITE_CONSTRAINT_CHECK';
    const machine = "INSERT INTO machines (id, name, pin, public_key, system, version, paired_at) VALUES ('m1', 'Mac', 'pin', 'key', 'macos', '1', 1);";
    expect(code(machine)).toBe('no error');
    // Lending is off until the owner turns it on, and with it the two dangerous ones.
    expect(rowsOf(path, 'machines')[0]).toMatchObject({ lend_mode: 'off', lend_full: 0, lend_foreign: 0, lend_accounts: '[]' });
    expect(code("UPDATE machines SET revoked_at = 2")).toBe(CHECK);
    expect(code("UPDATE machines SET lend_mode = 'checks', revoked_at = 2, revoked_why = 'unlinked'")).toBe(CHECK);
    expect(code("UPDATE projects SET main_state = 'elsewhere'")).toBe(CHECK);
    expect(code("UPDATE projects SET main_machine_id = 'm1'")).toBe(CHECK);
    expect(code("UPDATE approvals SET machine_id = 'm1' WHERE id = 'merge'")).toBe(CHECK);
    expect(code("UPDATE approvals SET machine_id = 'm1' WHERE id = 'ask'")).toBe('no error');
    expect(code("UPDATE tasks SET machine_id = 'nobody'")).toBe('SQLITE_CONSTRAINT_FOREIGNKEY');
    expect(code("INSERT INTO remote_jobs (machine_id, id, direction, project_id, kind, epoch, created_at) VALUES ('m1', 'j', 'out', 'p1', 'check', 1, 1)")).toBe(CHECK);
    expect(code("INSERT INTO project_machines (project_id, machine_id, created_at) VALUES ('p1', 'm1', 1)")).toBe('no error');
    expect(rowsOf(path, 'project_machines')[0]).toMatchObject({ send_ignored: 0 });
  });
});
