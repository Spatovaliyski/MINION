import Database from 'better-sqlite3';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sessionViewSchema, type TodoList } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { newSession, open, seeded, tempDir } from './fixture.ts';

it('opens sessions from before without a list, and asks the agents of their projects for one', () => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  migrate(db, migrations.slice(0, migrations.findIndex(({ name }) => name === 'to-do lists of agents')));
  db.exec(`
    INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at) VALUES ('a1', 'One', 'claude', 'subscription', 'C:/1', 'ready', 'not_applicable', 2, 1);
    INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/a', 30, '{"found":false,"gates":[],"hash":null,"error":null}', 1);
    INSERT INTO roles (project_id, name, title, access, instructions) VALUES ('p1', 'lead', 'Manager', 'read', '');
    INSERT INTO sessions (id, project_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 'lead', 'a1', 'Chat', 1);`);
  db.close();

  const { read } = open(path);
  const view = read.sessionView('s1')!;
  expect(sessionViewSchema.parse(view)).toEqual(view);
  expect(view).not.toHaveProperty('todo');
  expect(read.projectView('p1')!.agentTodos).toBe(true);
});

it('keeps the list of a session and the choice of a project', () => {
  const store = seeded();
  const todo: TodoList = { turnId: 'u1', steps: [{ text: 'Read', state: 'doing' }] };
  store.tx(w => {
    w.createSession(newSession('l1', null));
    w.updateSession('l1', { todo });
    w.updateProject('p1', { agentTodos: false });
  });
  expect(store.read.sessionView('l1')!.todo).toEqual(todo);
  expect(store.read.projectView('p1')!.agentTodos).toBe(false);
  store.tx(w => w.updateSession('l1', { todo: null }));
  expect(store.read.sessionView('l1')).not.toHaveProperty('todo');
});
