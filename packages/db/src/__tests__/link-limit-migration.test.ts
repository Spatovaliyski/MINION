import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { DEFAULT_LENDING, machineViewSchema } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { open, tempDir } from './fixture.ts';

it('keeps every link with its rights, and the limit for all of them, when the one of each goes', () => {
  const path = join(tempDir(), 'old.db');
  const db = new Database(path);
  migrate(db, migrations.slice(0, migrations.findIndex(({ name }) => name === 'one limit for linked computers')));
  const offer = { mode: 'checks', reports: false, roles: [], slots: 3, full: false, foreign: false, free: 1, lendsToOthers: true };
  db.exec(`
    INSERT INTO machines (id, name, pin, public_key, addresses, system, version, lend_mode, lend_reports, lend_roles, lend_slots, lend_full, lend_foreign, lend_accounts, offer, paired_at, last_seen_at, revoked_at, revoked_why) VALUES
      ('m1', 'Mac', 'pin1', 'key1', '["mac.local:4347"]', 'macos', '1.0', 'custom', 1, '["coder","tester"]', 5, 1, 1, '["a1","a2"]', '${JSON.stringify(offer)}', 1, 9, NULL, NULL),
      ('m2', 'Mini', 'pin2', 'key2', '[]', 'linux', '1.0', 'checks', 0, '[]', 2, 0, 0, '[]', NULL, 2, NULL, NULL, NULL),
      ('m3', 'Gone', 'pin3', 'key3', '[]', 'windows', '1.0', 'off', 0, '[]', 1, 0, 0, '[]', NULL, 3, NULL, 4, 'unlinked');
    INSERT INTO remote_jobs (machine_id, id, direction, project_id, kind, epoch, created_at) VALUES ('m2', 'j1', 'in', 'theirs', 'check', 1, 1);
    INSERT INTO settings VALUES ('machine', '{"programs":{},"allowedHosts":[],"link":true,"linkSlots":4}');`);
  db.close();

  const store = open(path);
  const { read } = store;
  const [mac, mini, gone] = read.machines();
  expect(mac).toEqual({
    id: 'm1', name: 'Mac', pin: 'pin1', publicKey: 'key1', addresses: ['mac.local:4347'], system: 'macos', version: '1.0', offer, pairedAt: 1, lastSeenAt: 9, revokedAt: null, revokedWhy: null,
    lending: { mode: 'custom', reports: true, roles: ['coder', 'tester'], full: true, foreign: true, accounts: ['a1', 'a2'] },
  });
  expect(machineViewSchema.shape.lending.parse(mac!.lending)).toEqual(mac!.lending);
  expect(mini).toMatchObject({ id: 'm2', lending: { ...DEFAULT_LENDING, mode: 'checks' }, revokedAt: null });
  expect(gone).toMatchObject({ id: 'm3', lending: DEFAULT_LENDING, revokedWhy: 'unlinked' });
  expect(read.openRemoteJobs({ direction: 'in' }).map(({ id }) => id)).toEqual(['j1']);
  expect(read.settings().machine).toMatchObject({ link: true, linkSlots: 4 });

  store.close();
  const now = new Database(path);
  expect([now.pragma('foreign_key_check'), now.pragma('integrity_check')]).toEqual([[], [{ integrity_check: 'ok' }]]);
  expect(now.prepare<[], { name: string }>("SELECT name FROM pragma_table_info('machines')").all().map(({ name }) => name)).not.toContain('lend_slots');
  now.close();
});
