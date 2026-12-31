import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { TEAM_TEMPLATE } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { NOW, open, tempDir } from './fixture.ts';

/** The version in which every merge still woke the Manager. */
const BEFORE = migrations.findIndex(({ name }) => name === 'leaner turns');

const MANAGER = `Turn the owner's goal into the smallest set of tasks that reaches it, and give each to the role that fits.
When a goal changes what people see or how they use it, start with a task for the Designer, and let the Developer's tasks depend on it.
Tell the owner in plain words what you planned, what is finished and what is stuck. Keep it short.`;
const DEVELOPER = `You build what the task asks for, in the style of the code around it.
Read the design notes the task names before you start.
Add or adapt tests for what you change. Prefer a small, complete change to a large one.`;

const updated = (roles: readonly (readonly [string, string])[] = [], tasks: readonly string[] = []) => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  try {
    migrate(db, migrations.slice(0, BEFORE));
    db.prepare("INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{}', ?)").run(NOW);
    for (const [name, text] of roles) {
      db.prepare("INSERT INTO roles (project_id, name, title, access, instructions) VALUES ('p1', ?, 'Title', ?, ?)").run(name, name === 'lead' ? 'read' : 'write', text);
    }
    db.prepare("INSERT INTO roles (project_id, name, title, access, instructions, reports_to) VALUES ('p1', 'design', 'Title', 'write', '', 'owner')").run();
    if (tasks.length > 0) db.prepare("INSERT INTO tasks (id, project_id, role, title, brief, acceptance, state, created_at, updated_at) VALUES ('owners', 'p1', 'design', 'T', 'B', 'A', 'ready', 1, 1)").run();
    for (const state of tasks) {
      db.prepare("INSERT INTO tasks (id, project_id, role, title, brief, acceptance, state, created_at, updated_at) VALUES (@state, 'p1', 'coder', 'T', 'B', 'A', @state, 1, 1)").run({ state });
    }
  } finally {
    db.close();
  }
  return open(path).read;
};

describe('the update to leaner turns', () => {
  it('gives a role the new text only where the owner left the old one as it was', () => {
    const edited = `${DEVELOPER}\nUse tabs.`;
    const texts = updated([['lead', MANAGER], ['developer', DEVELOPER], ['frontend', edited], ['backend', DEVELOPER.slice(0, -1)], ['empty', '']]).roles('p1').filter(({ name }) => name !== 'design');
    // The same as in a new project. A later change of the template needs an update of its own.
    const template = (role: string) => TEAM_TEMPLATE.find(({ name }) => name === role)?.instructions;
    expect(texts.map(({ name, instructions }) => [name, instructions])).toEqual([
      ['lead', template('lead')], ['developer', template('developer')], ['frontend', edited], ['backend', DEVELOPER.slice(0, -1)], ['empty', ''],
    ]);
  });

  it('still wakes the Manager for the tasks it planned before, and knows no goal yet', () => {
    const read = updated([], ['ready', 'review', 'needs_owner', 'merged', 'closed', 'cancelled']);
    expect(Object.fromEntries(read.tasks({ projectId: 'p1' }).map(task => [task.id, task.planAfter]))).toEqual({
      // The Manager has no part in the last one.
      ready: true, review: true, needs_owner: true, owners: false, merged: false, closed: false, cancelled: false,
    });
    expect(read.taskView('ready')?.usage).toBeNull();
    expect(updated().isGoalOver('p1')).toBe(false);
  });
});
