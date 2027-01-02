import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MESSAGE_BATCH_MS, projectViewSchema, REVIEWER_ROLE, roleChatId, type Store } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { codeOf, move, newMessage, newSession, newTask, NOW, open, seeded, startTurn, tempDir } from './fixture.ts';

const LIMITS = { leadSlots: 2, workerSlots: 2, resourceBlock: null };
const chatId = roleChatId('p1', 'coder');
const candidates = (store: Store, now = NOW) => store.read.schedulerInput(now, LIMITS).candidates;
const HANDOFF = { goal: 'Old goal', decisions: [], done: [], checks: [], remaining: [], risks: [], commits: [], by: 'system' as const, at: NOW };
const wait = [{ code: 'slots' as const, text: 'Others talk', until: null }];

describe('the conversation with a role', () => {
  it('stands beside the ones of the Manager and of a task, once per role', () => {
    const store = seeded();
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('s-task', 't1'));
      w.createSession(newSession('s-role', null, { role: 'coder' }));
    });
    // The newest session without a task isn't the Manager's.
    expect(store.read.openLeadSession('p1')).toBeNull();
    expect(store.read.lastLeadSession('p1')).toBeNull();
    expect(store.read.snapshot('p1', NOW)?.leadSessionId).toBeNull();

    store.tx(w => w.createSession(newSession('s-lead', null)));
    expect(store.read.openLeadSession('p1')?.id).toBe('s-lead');
    expect(store.read.snapshot('p1', NOW)?.leadSessionId).toBe('s-lead');
    expect(store.read.openRoleSession('p1', 'coder')?.id).toBe('s-role');
    expect(store.read.openTaskSession('t1')?.id).toBe('s-task');

    expect(codeOf(() => store.tx(w => w.createSession(newSession('again', null, { role: 'coder' }))))).toBe('conflict');
    expect(codeOf(() => store.tx(w => w.createSession(newSession('again', null))))).toBe('conflict');
    store.tx(w => {
      w.updateSession('s-role', { endedAt: NOW });
      w.createSession(newSession('later', null, { role: 'coder' }));
    });
    expect(store.read.lastRoleSession('p1', 'coder')?.id).toBe('later');
    // An older one that went on after it ended last.
    store.tx(w => {
      w.updateSession('later', { endedAt: NOW + 1 });
      w.updateSession('s-role', { endedAt: NOW + 2 });
    });
    expect(store.read.lastRoleSession('p1', 'coder')?.id).toBe('s-role');
  });

  it('runs beside the Manager, and counts its own turns', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('s-lead', null));
      w.createSession(newSession('s-role', null, { role: 'coder' }));
      startTurn(w, 'r1', 's-lead');
      startTurn(w, 'r2', 's-role');
    });
    expect(store.read.leadTurnsInARow('p1')).toBe(1);
    expect(store.read.roleChat('p1', 'coder').turnsInARow).toBe(1);
    expect(store.read.schedulerInput(NOW, LIMITS).slots).toEqual({ lead: { total: 2, inUse: 2, advisers: 1 }, worker: { total: 2, inUse: 0 } });
    // Neither fills the account up for workers.
    expect(store.read.schedulerInput(NOW, LIMITS).accounts.get('a1')?.running).toBe(0);
  });

  it('starts its count again with the owner, a task that moved, and the end of a pause', () => {
    const store = seeded();
    const turn = (id: string) =>
      store.tx(w => {
        startTurn(w, id, 's-role');
        w.endTurn(id, { outcome: 'ok', at: NOW });
      });
    const count = () => store.read.roleChat('p1', 'coder').turnsInARow;
    store.tx(w => {
      w.createTask(newTask('t1'));
      w.createSession(newSession('s-role', null, { role: 'coder' }));
    });
    turn('r1');
    store.tx(w => w.createMessage(newMessage('m1', { recipient: 'role:coder' })));
    expect(count()).toBe(0);
    turn('r2');
    store.tx(w => move(w, 't1', 'running'));
    expect(count()).toBe(0);
    turn('r3');
    store.tx(w => w.updateRoleChat('p1', 'coder', { pausedReason: 'Stopped by you' }));
    expect(count()).toBe(1);
    store.tx(w => w.updateRoleChat('p1', 'coder', { pausedReason: null }));
    expect(count()).toBe(0);
  });

  it('shows in the project only while it is paused or waits', () => {
    const store = seeded();
    const chats = () => projectViewSchema.parse(store.read.projectView('p1')).roleChats;
    const { title } = store.read.role('p1', 'coder')!;
    expect(chats()).toEqual([]);
    expect(store.tx(w => w.setRoleWait('p1', 'coder', wait))).toBe(true);
    expect(store.tx(w => w.setRoleWait('p1', 'coder', wait))).toBe(false);
    expect(chats()).toEqual([{ role: 'coder', title, pausedReason: null, wait }]);
    store.tx(w => {
      w.setRoleWait('p1', 'coder', []);
      w.updateRoleChat('p1', 'coder', { pausedReason: 'Stopped by you' });
    });
    expect(chats()).toEqual([{ role: 'coder', title, pausedReason: 'Stopped by you', wait: [] }]);
    store.tx(w => w.updateRoleChat('p1', 'coder', { pausedReason: null }));
    expect(chats()).toEqual([]);
    expect(codeOf(() => store.tx(w => w.updateRoleChat('p1', 'nobody', { pausedReason: 'x' })))).toBe('not_found');
    expect(codeOf(() => store.tx(w => w.setRoleWait('p1', 'lead', wait)))).toBe('rule_broken');
  });
});

describe('scheduling the conversation with a role', () => {
  it('asks for a reader, whatever the role may do in a task', () => {
    const store = seeded();
    store.tx(w => w.createMessage(newMessage('m1', { recipient: 'role:coder' })));
    expect(candidates(store)).toMatchObject([
      { lane: 'role', id: chatId, projectId: 'p1', access: 'read', pausedReason: null, boundAccountId: null, bindings: [{ accountId: 'a1' }], holds: [] },
    ]);
  });

  it('stays with its account, and waits for its own pause, back-off and turn only', () => {
    const store = seeded();
    store.tx(w => {
      w.updateProject('p1', { leadPausedReason: 'The Manager is paused', leadNotBefore: NOW + 5 });
      w.createSession(newSession('s-role', null, { role: 'coder' }));
      w.createMessage(newMessage('m1', { recipient: 'role:coder' }));
    });
    expect(candidates(store)).toMatchObject([{ pausedReason: null, notBefore: null, boundAccountId: 'a1' }]);

    store.tx(w => w.updateRoleChat('p1', 'coder', { pausedReason: 'Stopped by you', notBefore: NOW + 9 }));
    expect(candidates(store)).toMatchObject([{ pausedReason: 'Stopped by you', notBefore: { at: NOW + 9, why: 'backoff' } }]);
    store.tx(w => startTurn(w, 'r1', 's-role'));
    expect(candidates(store)).toEqual([]);
  });

  it('collects messages of others for a moment', () => {
    const store = seeded();
    store.tx(w => w.createMessage(newMessage('m1', { sender: 'system', recipient: 'role:coder' })));
    expect(candidates(store)).toMatchObject([{ notBefore: { at: NOW + MESSAGE_BATCH_MS, why: 'batching' } }]);
  });

  it('starts a review at once, because each change is read by itself', () => {
    const store = seeded();
    store.tx(w => {
      w.saveRole('p1', REVIEWER_ROLE, { title: 'Reviewer', access: 'read', instructions: '', bindings: [] });
      w.createMessage(newMessage('m1', { sender: 'system', recipient: `role:${REVIEWER_ROLE}` }));
    });
    expect(candidates(store)).toMatchObject([{ id: roleChatId('p1', REVIEWER_ROLE), notBefore: null }]);
  });

  it('forgets the messages and the conversation of a deleted role, also when another one gets its name', () => {
    const store = seeded();
    store.tx(w => {
      w.createSession(newSession('s-role', null, { role: 'coder' }));
      w.updateSession('s-role', { endedAt: NOW, handoff: HANDOFF });
      w.createMessage(newMessage('m1', { recipient: 'role:coder' }));
      w.updateRoleChat('p1', 'coder', { pausedReason: 'Stopped by you' });
      w.deleteRole('p1', 'coder');
    });
    expect(candidates(store)).toEqual([]);
    store.tx(w => w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [] }));
    expect(candidates(store)).toEqual([]);
    expect(store.read.pendingMessages('p1', 'role:coder')).toEqual([]);
    expect(store.read.lastRoleSession('p1', 'coder')?.handoff).toBeNull();
    expect(store.read.roleChat('p1', 'coder').pausedReason).toBeNull();
  });
});

describe('the migration', () => {
  it('keeps the sessions of the Manager, and still allows only one of them', () => {
    const path = join(tempDir(), 'old.db');
    const db = new Database(path);
    migrate(db, migrations.slice(0, migrations.findIndex(({ name }) => name === 'role conversations')));
    db.exec(`
      INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at)
        VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{"found":false,"gates":[],"hash":null,"error":null}', ${NOW});
      INSERT INTO accounts (id, alias, provider, auth, home_dir, status, sandbox, max_parallel, created_at)
        VALUES ('a1', 'Claude', 'claude', 'subscription', 'C:/homes/1', 'ready', 'not_applicable', 2, ${NOW});
      INSERT INTO roles (project_id, name, title, access, instructions) VALUES ('p1', 'lead', 'Manager', 'read', ''), ('p1', 'coder', 'Coder', 'write', '');
      INSERT INTO sessions (id, project_id, task_id, role, account_id, title, created_at, ended_at) VALUES ('old', 'p1', NULL, 'lead', 'a1', 'Old', ${NOW}, ${NOW});
      INSERT INTO sessions (id, project_id, task_id, role, account_id, title, created_at) VALUES ('s1', 'p1', NULL, 'lead', 'a1', 'Now', ${NOW});`);
    db.close();
    const store = open(path);
    expect(store.read.openLeadSession('p1')?.id).toBe('s1');
    expect(codeOf(() => store.tx(w => w.createSession(newSession('s2', null))))).toBe('conflict');
    store.tx(w => w.createSession(newSession('s3', null, { role: 'coder' })));
  });
});
