import Database from 'better-sqlite3';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { modelInfoSchema } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { newSession, NOW, open, seeded, tempDir } from './fixture.ts';

it('names the levels in the lists of models, and says nothing about a turn from before', () => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  migrate(db, migrations.slice(0, 19));
  const models = [
    { id: 'opus', name: 'Opus', description: '', isDefault: true, isOlder: false, efforts: ['low', 'xhigh'] },
    { id: 'haiku', name: 'Haiku', description: '', isDefault: false, efforts: [] },
    { id: 'old', name: 'Old', description: '', isDefault: false },
  ];
  const account = db.prepare("INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at, models) VALUES (?, ?, 'claude', 'subscription', ?, 'ready', 'not_applicable', 2, 1, ?)");
  account.run('a1', 'One', 'C:/1', JSON.stringify(models));
  account.run('a2', 'Two', 'C:/2', '[]');
  db.exec(`
    INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/a', 30, '{"found":false,"gates":[],"hash":null,"error":null}', 1);
    INSERT INTO roles (project_id, name, title, access, instructions) VALUES ('p1', 'lead', 'Manager', 'read', '');
    INSERT INTO sessions (id, project_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 'lead', 'a1', 'Chat', 1);
    INSERT INTO turns (id, session_id, prompt, state, started_at, ended_at) VALUES ('u1', 's1', 'Go', 'ok', 1, 2);`);
  db.close();

  const { read } = open(path);
  const [opus, haiku, old] = read.account('a1')!.models.map(model => modelInfoSchema.parse(model));
  expect(opus).toEqual({ ...models[0], efforts: [{ id: 'low', name: 'Low' }, { id: 'xhigh', name: 'Xhigh' }] });
  expect([haiku, old]).toEqual(models.slice(1));
  expect(read.account('a2')!.models).toEqual([]);
  expect(read.sessionView('s1')).not.toHaveProperty('setup');
});

it('keeps what each turn was started with, and what the provider said about it', () => {
  const store = seeded();
  const setup = () => store.read.sessionView('l1')!.setup;
  const start = (id: string, model: string | null) => store.tx(w => w.startTurn({ id, sessionId: 'l1', prompt: 'Go', setup: { model, effort: 'high' }, startedAt: NOW, messageIds: [] }));
  store.tx(w => w.createSession(newSession('l1', null)));
  expect(setup()).toBeNull();

  start('u1', 'opus');
  const reported = { model: 'claude-haiku-5-5', modelName: 'Haiku 5.5' };
  expect(store.tx(w => w.reportSetup('u1', reported))).toBe(true);
  expect(store.tx(w => w.reportSetup('u1', reported))).toBe(false);
  expect(setup()).toEqual({ model: 'opus', effort: 'high', reported });

  store.tx(w => w.endTurn('u1', { outcome: 'ok', at: NOW }));
  expect(setup()).toEqual({ model: 'opus', effort: 'high', reported });
  start('u2', null);
  expect(setup()).toEqual({ model: null, effort: 'high' });
});
