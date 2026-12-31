import { readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { migrations } from './migrations.ts';

/**
 * An older version of the app refuses a database that a newer one has changed. So the way back
 * needs a copy from before: `minion.db.backup-14` holds format 14. Only the last one is kept,
 * because a database can be large. A copy that can't be made stops the start, with nothing changed.
 */
export const backUpOldFormat = (db: Database, file: string, newest: number = migrations.length): void => {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'schema_version'").get()) return;
  const found = db.prepare<[], number>('SELECT coalesce(max(version), 0) FROM schema_version').pluck().get() ?? 0;
  if (found === 0 || found >= newest) return;

  const folder = path.dirname(file);
  const start = `${path.basename(file)}.backup-`;
  const name = `${start}${found}`;
  const unfinished = path.join(folder, `${name}.part`);
  rmSync(unfinished, { force: true });
  // Unlike a copy of the file, it includes what is still in the log beside it.
  db.prepare('VACUUM INTO ?').run(unfinished);
  renameSync(unfinished, path.join(folder, name));
  for (const other of readdirSync(folder)) {
    if (other.startsWith(start) && other !== name) rmSync(path.join(folder, other), { force: true });
  }
};
