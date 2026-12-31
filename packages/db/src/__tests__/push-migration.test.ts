import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, newProject, newTask, NOW, open, SHA, SHA2 } from './fixture.ts';

it('asks before every push in a project that is here already, and keeps its approvals', () => {
  const db = new Database(':memory:');
  migrate(db, migrations.slice(0, 18));
  db.prepare("INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at, merge_policy) VALUES ('p1', 'Shop', 'C:/code/a', 30, '{}', 1, 'auto')").run();
  db.prepare("INSERT INTO tasks (id, project_id, role, title, brief, acceptance, created_at, updated_at) VALUES ('t1', 'p1', 'dev', 'x', 'x', 'x', 1, 1)").run();
  const add = db.prepare("INSERT INTO approvals (id, project_id, task_id, title, detail, status, created_at) VALUES (?, 'p1', 't1', 'Merge', ?, ?, 1)");
  add.run('a2', JSON.stringify({ kind: 'merge', headSha: SHA, recommendation: null }), 'allowed');
  add.run('a1', JSON.stringify({ kind: 'merge', headSha: SHA2, recommendation: 'Good' }), 'pending');

  migrate(db);
  expect(db.prepare('SELECT push_policy FROM projects').all()).toEqual([{ push_policy: 'ask' }]);
  expect(db.prepare('SELECT may_push FROM tasks').all()).toEqual([{ may_push: 0 }]);
  expect(db.prepare('SELECT id, head_sha, status, push_wish FROM approvals ORDER BY rowid').all()).toEqual([
    { id: 'a2', head_sha: SHA, status: 'allowed', push_wish: null },
    { id: 'a1', head_sha: SHA2, status: 'pending', push_wish: null },
  ]);
  db.close();
});

const remote = { name: 'GitHub', address: 'github.com/me/shop', branch: 'main' };
const choice = { headSha: SHA, fromSha: null, remote };

it('keeps one open request to push, and no push without a permission', () => {
  const store = open();
  const request = (id: string) => ({ id, projectId: 'p1', turnId: null, taskId: null, title: 'Push', createdAt: NOW, detail: { kind: 'push' as const, ...choice, count: 0, others: 0, commits: [], why: 'manager' as const, reason: null } });
  store.tx(w => {
    w.createProject(newProject());
    w.createApproval(request('a1'));
  });
  expect(codeOf(() => store.tx(w => w.createApproval(request('a2'))))).toBe('conflict');
  expect(codeOf(() => store.tx(w => w.savePush('p1', { state: 'wanted' })))).not.toBe('no error');
  store.tx(w => w.savePush('p1', { due: 'd1' }));
  store.tx(w => w.savePush('p1', { state: 'wanted', id: 'x', by: 'auto', choice }));
  expect(store.read.push('p1')).toEqual({ projectId: 'p1', due: 'd1', state: 'wanted', id: 'x', by: 'auto', choice, attempts: 0, notBefore: null, failure: null });
});

it('ends the wish for a push with the approval it belongs to, and every permission with the project', () => {
  const store = open();
  const merge = (id: string, headSha: string) => ({ id, projectId: 'p1', turnId: null, taskId: 't1', title: 'Merge', createdAt: NOW, detail: { kind: 'merge' as const, headSha, recommendation: null } });
  store.tx(w => {
    w.createProject(newProject());
    w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [] });
    w.createTask(newTask('t1'));
    w.updateTask('t1', { mayPush: true }, NOW);
    w.createApproval(merge('a1', SHA));
    w.resolveApproval('a1', 'allowed', NOW);
    w.setPushWish('a1', choice);
    w.updateProject('p1', { pushPolicy: 'auto' });
  });
  expect(store.read.pushWish('t1', SHA)).toEqual(choice);
  expect(store.read.pushWish('t1', SHA2)).toBeNull();
  store.tx(w => {
    w.createApproval(merge('a2', SHA));
    w.resolveApproval('a2', 'denied', NOW + 1);
  });
  expect(store.read.pushWish('t1', SHA)).toBeNull();

  store.tx(w => {
    w.savePush('p1', { state: 'wanted', id: 'x', by: 'auto', choice });
    w.archiveProject('p1', NOW);
    w.createProject(newProject('p2', { rootPath: 'C:/code/p1' }));
  });
  expect([store.read.project('p1')?.pushPolicy, store.read.task('t1')?.mayPush, store.read.push('p1').state]).toEqual(['ask', false, 'idle']);
});
