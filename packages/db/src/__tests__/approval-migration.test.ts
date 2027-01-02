import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import type { NewApproval } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, newSession, newTask, NOW, seeded } from './fixture.ts';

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

it('gives the Manager a part only in a command of a task that the check was not certain about', () => {
  const store = seeded();
  const command = (isCertain: boolean): NewApproval['detail'] => ({ kind: 'command', command: 'rm -rf $X', cwd: null, danger: { isCertain, why: 'unknown_target', target: '$X' } });
  store.tx(w => {
    w.createTask(newTask('t1'));
    w.createSession(newSession('s1', 't1'));
    w.startTurn({ id: 'u1', sessionId: 's1', prompt: 'x', startedAt: NOW, messageIds: [] });
  });
  const asked = { did: 'asked', reason: null } as const;
  const create = (id: string, more: Partial<NewApproval> = {}) =>
    codeOf(() => store.tx(w => w.createApproval({ id, projectId: 'p1', turnId: 'u1', taskId: 't1', title: 'x', detail: command(false), createdAt: NOW, lead: asked, ...more })));
  expect(create('ok')).toBe('no error');
  expect(create('own', { lead: undefined as never })).toBe('no error');
  expect(create('plain', { detail: { kind: 'command', command: 'pnpm add x', cwd: null } })).toBe('no error');
  store.tx(w => w.resolveApproval('plain', 'expired', NOW));
  for (const more of [{ detail: command(true) }, { detail: { kind: 'tool', name: 'x', input: {} } }, { taskId: null }] satisfies Partial<NewApproval>[]) {
    expect(create('bad', more)).not.toBe('no error');
  }

  // It can't say something else than what happened, and what the owner alone decides never goes back.
  expect(codeOf(() => store.tx(w => w.resolveApproval('ok', 'denied', NOW, { lead: { did: 'allowed', reason: 'x' } })))).not.toBe('no error');
  expect(codeOf(() => store.tx(w => w.leaveApproval('own', { did: 'no_answer', reason: null }, NOW)))).toBe('not_found');
  store.tx(w => w.leaveApproval('ok', { did: 'passed_on', reason: 'Yours' }, NOW + 5));
  expect(store.read.taskDetail('t1')?.requests).toMatchObject([{ id: 'ok', status: 'pending', ownerUntil: NOW + 5, lead: { did: 'passed_on', reason: 'Yours' } }, { id: 'plain' }]);
  store.tx(w => w.resolveApproval('ok', 'allowed', NOW + 1));
  expect(codeOf(() => store.tx(w => w.leaveApproval('ok', { did: 'no_answer', reason: null }, NOW)))).toBe('not_found');
  expect(store.read.approval('ok')).toMatchObject({ status: 'allowed', lead: { did: 'passed_on' } });

  // Waiting is never a yes, and only what had an end can have reached it.
  expect(create('timed', { lead: undefined as never, detail: command(true), ownerUntil: NOW + 5 })).toBe('no error');
  expect(create('bad', { lead: undefined as never, taskId: null, ownerUntil: NOW + 5 })).not.toBe('no error');
  for (const status of ['allowed', 'expired'] as const) expect(codeOf(() => store.tx(w => w.resolveApproval('timed', status, NOW, { unanswered: true })))).not.toBe('no error');
  expect(codeOf(() => store.tx(w => w.resolveApproval('own', 'denied', NOW, { unanswered: true })))).not.toBe('no error');
  store.tx(w => w.resolveApproval('timed', 'denied', NOW + 5, { unanswered: true }));
  expect(store.read.taskDetail('t1')?.requests?.find(({ id }) => id === 'timed')).toMatchObject({ status: 'denied', unanswered: true, ownerUntil: NOW + 5 });
  expect(store.read.approval('own')).not.toHaveProperty('unanswered');
});
