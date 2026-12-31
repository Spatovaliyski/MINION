import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import Database from 'better-sqlite3';
import { OrcError, type Reader, type Store, type StoredEvent, type Writer } from '@orc/contracts';
import { backUpOldFormat } from './backup.ts';
import { asOrcError } from './errors.ts';
import { readMeta, writeMeta } from './meta.ts';
import { migrate } from './migrations.ts';
import { createReader } from './reader.ts';
import { createSql, type Sql } from './sql.ts';
import { createMutations, type Mutations } from './writer.ts';

export interface StoreOptions {
  /** Default: the console. Must not throw. */
  onSubscriberError?: (error: unknown) => void;
}

interface Subscriber {
  callback: (events: StoredEvent[]) => void;
  /** Newest event when it subscribed. It read everything up to here itself. */
  after: number;
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (value as { then?: unknown }).then === 'function';

/**
 * A copy put back from a backup has the same content as the original once had, but it is
 * another file. Clients that saw later events must notice, so the file itself is part of the epoch.
 */
const claimEpoch = (sql: Sql, path: string): string => {
  const { ino, birthtimeNs } = statSync(path, { bigint: true });
  const file = `${ino}:${birthtimeNs}`;
  const known = readMeta(sql, 'epoch');
  if (known !== undefined && readMeta(sql, 'file') === file) return known;
  const epoch = randomUUID();
  writeMeta(sql, 'epoch', epoch);
  writeMeta(sql, 'file', file);
  return epoch;
};

/**
 * Opens the database file, creating it when needed. The folder has to exist.
 * `read` uses a connection of its own: during a transaction it still shows the last commit.
 */
export const openStore = (path: string, { onSubscriberError = error => console.error('An event subscriber failed', error) }: StoreOptions = {}): Store => {
  const main = new Database(path, { timeout: 5000 });
  let reading: Database.Database;
  let epoch: string;
  const sql = createSql(main);
  try {
    if (main.pragma('journal_mode = WAL', { simple: true }) !== 'wal') throw new Error('The database file does not support WAL');
    // Git can't take part in a transaction. What is stored before a merge has to survive a power cut.
    main.pragma('synchronous = FULL');
    backUpOldFormat(main, path);
    migrate(main);
    epoch = main.transaction(() => claimEpoch(sql, path)).immediate();
    reading = new Database(path, { readonly: true, fileMustExist: true, timeout: 5000 });
  } catch (error) {
    main.close();
    throw error;
  }

  const read = createReader(createSql(reading), epoch);
  const inside: Reader = createReader(sql, epoch);
  let batch: StoredEvent[] = [];
  const mutations = createMutations(sql, inside, event => batch.push(event));
  /** A method that fails half way leaves nothing behind, even when the caller catches the error and goes on. */
  const whole = main.transaction((work: () => unknown) => work());

  const subscribers = new Set<Subscriber>();
  const queue: StoredEvent[][] = [];
  let publishing = false;
  let writing = false;
  let closed = false;

  /** A subscriber may write too. Its events wait until everyone has seen the ones before. */
  const publish = (): void => {
    if (publishing) return;
    publishing = true;
    try {
      for (let events = queue.shift(); events; events = queue.shift()) {
        for (const subscriber of [...subscribers]) {
          if (!subscribers.has(subscriber)) continue;
          const news = events.filter(event => event.seq > subscriber.after);
          if (news.length === 0) continue;
          try {
            subscriber.callback(news);
          } catch (error) {
            onSubscriberError(error);
          }
        }
      }
    } finally {
      publishing = false;
    }
  };

  const createWriter = (isOpen: () => boolean): Writer => {
    const check = (): void => {
      if (!isOpen()) throw new Error('This writer only works inside its own transaction');
      // A full disk makes SQLite give up the transaction by itself. Going on would store single statements.
      if (!main.inTransaction) throw new Error('The transaction was rolled back');
    };
    const guard = <T extends object>(methods: T, call: (method: () => unknown) => unknown): T =>
      Object.fromEntries(
        Object.entries(methods).map(([name, method]) => [
          name,
          (...args: unknown[]) => {
            check();
            return call(() => (method as (...args: unknown[]) => unknown)(...args));
          },
        ]),
      ) as T;

    return {
      ...guard<Reader>(inside, method => method()),
      ...guard<Mutations>(mutations, method => {
        try {
          return whole(method);
        } catch (error) {
          throw asOrcError(error);
        }
      }),
    };
  };

  return {
    read,
    epoch,
    tx: fn => {
      if (closed) throw new OrcError('unavailable', 'The database is closed');
      if (writing) throw new Error('Transactions do not nest: pass the writer on instead');
      writing = true;
      batch = [];
      let open = true;
      try {
        main.exec('BEGIN IMMEDIATE');
        const result = fn(createWriter(() => open));
        open = false;
        if (isThenable(result)) {
          // The rest of it will fail on the closed writer. That is reported here, once.
          result.then(undefined, () => undefined);
          throw new Error('A transaction must not be async: it would commit before its work is done');
        }
        main.exec('COMMIT');
        queue.push(batch);
        return result;
      } catch (error) {
        open = false;
        batch = [];
        if (main.inTransaction) main.exec('ROLLBACK');
        throw error;
      } finally {
        writing = false;
        publish();
      }
    },
    subscribe: callback => {
      const subscriber: Subscriber = { callback, after: read.latestSeq() };
      subscribers.add(subscriber);
      return () => void subscribers.delete(subscriber);
    },
    close: () => {
      if (closed) return;
      if (writing) throw new Error('The database cannot be closed inside a transaction');
      closed = true;
      subscribers.clear();
      // The writer goes last, so that it can fold the log back into the file.
      reading.close();
      main.close();
    },
  };
};
