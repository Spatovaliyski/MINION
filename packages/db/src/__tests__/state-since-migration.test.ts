import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';
import { core, NOW, open, seeded, newTask, tempDir } from './fixture.ts';

const BEFORE = migrations.findIndex(({ name }) => name === 'state since');

it('takes the last change of a task from before for the start of its state', () => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  try {
    migrate(db, migrations.slice(0, BEFORE));
    db.exec(`
      INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{"found":false,"gates":[],"hash":null,"error":null}', ${NOW});
      INSERT INTO roles (project_id, name, title, access, instructions) VALUES ('p1', 'coder', 'Coder', 'write', '');
      INSERT INTO tasks (id, project_id, role, title, brief, acceptance, created_at, updated_at) VALUES ('t1', 'p1', 'coder', 'One', 'B', 'A', ${NOW}, ${NOW + 5});`);
  } finally {
    db.close();
  }

  expect(open(path).read.taskView('t1')).toMatchObject({ stateSince: NOW + 5, goalId: null });
});

it('starts anew with each state, and with nothing else', () => {
  const store = seeded();
  const since = () => store.read.taskView('t9')?.stateSince;
  store.tx(w => w.createTask(newTask('t9')));
  expect(since()).toBe(NOW);
  store.tx(w => w.applyTransition('t9', 'ready', core('merging'), NOW + 1));
  store.tx(w => w.updateTask('t9', { progressNote: 'x' }, NOW + 2));
  // A step of the merge.
  store.tx(w => w.applyTransition('t9', 'merging', core('merging', { mergeRecorded: true }), NOW + 3));
  expect(since()).toBe(NOW + 1);
});
