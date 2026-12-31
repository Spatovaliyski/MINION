import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';

it('keeps full access where the owner had turned it on, and asks everywhere else', () => {
  const db = new Database(':memory:');
  migrate(db, migrations.slice(0, 15));
  const config = JSON.stringify({ found: false, gates: [], hash: null, error: null });
  const add = db.prepare("INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at, full_access) VALUES (?, ?, ?, 30, ?, 1, ?)");
  add.run('p1', 'Shop', 'C:/code/a', config, 0);
  add.run('p2', 'Blog', 'C:/code/b', config, 1);

  migrate(db);
  expect(db.prepare('SELECT id, approval_mode FROM projects ORDER BY id').all()).toEqual([
    { id: 'p1', approval_mode: 'ask' },
    { id: 'p2', approval_mode: 'full' },
  ]);
  db.close();
});
