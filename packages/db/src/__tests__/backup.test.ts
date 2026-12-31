import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { backUpOldFormat } from '../backup.ts';
import { migrate, migrations } from '../migrations.ts';
import { open, tempDir } from './fixture.ts';

const NEWEST = migrations.length;
const backups = (folder: string) => readdirSync(folder).filter(name => name.includes('backup'));

const old = (file: string, format: number) => {
  const db = new Database(file);
  // As the app has it: what was written last is still in the log beside the file.
  db.pragma('journal_mode = WAL');
  migrate(db, migrations.slice(0, format));
  db.exec("INSERT INTO settings VALUES ('k', '1')");
  return db;
};

describe('backUpOldFormat', () => {
  it('keeps the data in its old format before an update changes it', () => {
    const folder = tempDir();
    const file = join(folder, 'minion.db');
    old(file, NEWEST - 1).close();

    open(file);

    const copy = new Database(join(folder, `minion.db.backup-${NEWEST - 1}`), { readonly: true });
    try {
      expect(copy.prepare('SELECT max(version) FROM schema_version').pluck().get()).toBe(NEWEST - 1);
      expect(copy.prepare("SELECT value FROM settings WHERE key = 'k'").pluck().get()).toBe('1');
    } finally {
      copy.close();
    }
  });

  it('makes none of a new database or of one that is up to date', () => {
    const folder = tempDir();
    const file = join(folder, 'minion.db');

    open(file).close();
    open(file);

    expect(existsSync(file)).toBe(true);
    expect(backups(folder)).toEqual([]);
  });

  it('keeps only the last one, and writes over one from a failed update', () => {
    const folder = tempDir();
    const file = join(folder, 'minion.db');
    const db = old(file, NEWEST - 2);
    try {
      backUpOldFormat(db, file);
      backUpOldFormat(db, file);
      expect(backups(folder)).toEqual([`minion.db.backup-${NEWEST - 2}`]);

      migrate(db, migrations.slice(0, NEWEST - 1));
      backUpOldFormat(db, file);
      expect(backups(folder)).toEqual([`minion.db.backup-${NEWEST - 1}`]);
    } finally {
      db.close();
    }
  });
});
