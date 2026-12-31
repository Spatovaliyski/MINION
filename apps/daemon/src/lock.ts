import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OrcError } from '@orc/contracts';

export interface Lock {
  /** Leaves a note for whoever tries to start a second one. */
  announce(info: { pid: number; port: number }): void;
  release(): void;
}

/**
 * Two daemons on one data folder would dispatch the same work twice. The operating system holds
 * this lock on an open file and lets go of it however the process ends, so there is no stale lock
 * to guess about after a crash, unlike with a file that contains a pid. SQLite is only the
 * portable way to such a file lock; nothing is stored in it.
 */
export const takeLock = (dataDir: string): Lock => {
  const note = path.join(dataDir, 'daemon.json');
  const db = new DatabaseSync(path.join(dataDir, 'daemon.lock'));
  try {
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (!/locked|busy/i.test((error as Error).message)) throw error;
    let other: unknown = null;
    try {
      other = JSON.parse(readFileSync(note, 'utf8'));
    } catch {
      // The other one may still be starting. The note is only for the message.
    }
    throw new OrcError('conflict', 'MINION is already running with this data folder', other);
  }
  return {
    announce: info => writeFileSync(note, JSON.stringify(info)),
    release: () => {
      if (db.isOpen) db.close();
    },
  };
};
