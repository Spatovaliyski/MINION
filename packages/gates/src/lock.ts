import { mkdirSync, truncateSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { APP_SLUG } from '@orc/contracts';

const POLL_MS = 200;
const SQLITE_BUSY = 5;
const SQLITE_NOTADB = 26;

export const defaultLockPath = () => path.join(os.tmpdir(), `${APP_SLUG}-exclusive-gate.lock`);

export interface MachineLock {
  /** Null when `signal` aborted first. Otherwise returns the function that releases the lock. */
  acquire(signal: AbortSignal, onWait?: () => void): Promise<(() => void) | null>;
}

/**
 * A lock shared by every process on this computer that uses the same file. It is SQLite's own file
 * lock, because the system drops that one when its holder dies, so a crash never leaves it stuck.
 */
export const createMachineLock = (file: string): MachineLock => {
  const tryLock = (): (() => void) | null => {
    const database = new DatabaseSync(file);
    try {
      database.exec('BEGIN EXCLUSIVE');
      return () => database.close();
    } catch (error) {
      database.close();
      const { errcode } = error as { errcode?: number };
      if (errcode === SQLITE_BUSY) return null;
      if (errcode === SQLITE_NOTADB) {
        // Any program can write into the temp folder, and no exclusive gate would ever run again.
        truncateSync(file);
        return tryLock();
      }
      throw error;
    }
  };

  return {
    acquire: async (signal, onWait) => {
      mkdirSync(path.dirname(file), { recursive: true });
      let waited = false;
      while (!signal.aborted) {
        const release = tryLock();
        if (release) return release;
        if (!waited) onWait?.();
        waited = true;
        await sleep(POLL_MS, undefined, { signal }).catch(() => {});
      }
      return null;
    },
  };
};
