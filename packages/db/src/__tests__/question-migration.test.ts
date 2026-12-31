import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';
import { NOW, open, tempDir } from './fixture.ts';

/** The version before an option could be more than its text. */
const BEFORE = migrations.findIndex(({ name }) => name === 'question choices');

it('keeps the questions from before options could be explained, open and answered', () => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  try {
    migrate(db, migrations.slice(0, BEFORE));
    db.exec(`
      INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{"found":false,"gates":[],"hash":null,"error":null}', ${NOW});
      INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at) VALUES ('a1', 'Claude', 'claude', 'subscription', 'C:/h', 'ready', 'not_applicable', 2, ${NOW});
      INSERT INTO sessions (id, project_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 'lead', 'a1', 'Chat', ${NOW});
      INSERT INTO turns (id, session_id, prompt, state, started_at, ended_at) VALUES ('u1', 's1', 'Go', 'ok', ${NOW}, ${NOW});
      INSERT INTO questions (id, project_id, session_id, turn_id, audience, asked_by, body, options, answer, created_at, answered_at) VALUES
        ('open', 'p1', 's1', 'u1', 'owner', 'lead', 'Which?', '["Zoo, or \\"park\\"","A","10"]', NULL, ${NOW}, NULL),
        ('done', 'p1', 's1', 'u1', 'owner', 'lead', 'Why?', '[]', 'Because', ${NOW}, ${NOW});`);
  } finally {
    db.close();
  }

  const { read } = open(path);
  expect(read.questionView('open')).toMatchObject({ context: null, body: 'Which?', multiple: false, answer: null });
  // In the order they were asked in, which gives them their letters.
  expect(read.questionView('open')?.options).toEqual([{ label: 'Zoo, or "park"' }, { label: 'A' }, { label: '10' }]);
  expect(read.questionView('done')).toMatchObject({ options: [], multiple: false, answer: 'Because' });
});
