import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { StoredEvent, Writer } from '@orc/contracts';
import { migrate, migrations } from '../migrations.ts';
import { emit, newMessage, newProject, NOW, open, seeded, tempDir } from './fixture.ts';

const progress = (w: Writer, text: string): number => emit(w, 'task.progress', { taskId: 't1', text });
const textsOf = (events: StoredEvent[]): string[] => events.map(event => (event.type === 'task.progress' ? event.payload.text : event.type));

describe('transactions', () => {
  it('stores a change and its event together, or neither', () => {
    const store = open();
    const seen = vi.fn();
    store.subscribe(seen);

    expect(() =>
      store.tx(w => {
        w.createProject(newProject());
        progress(w, 'lost');
        throw new Error('boom');
      }),
    ).toThrow('boom');

    expect(store.read.projects()).toEqual([]);
    expect(store.read.latestSeq()).toBe(0);
    expect(seen).not.toHaveBeenCalled();

    store.tx(w => progress(w, 'kept'));
    // The number of the rolled back event is used again, so clients never see a gap.
    expect(store.read.events(0, 10).map(event => event.seq)).toEqual([1]);
  });

  it('returns the result and keeps working after a failure', () => {
    const store = open();
    expect(() => store.tx(() => { throw new Error('first'); })).toThrow('first');
    expect(store.tx(w => w.createProject(newProject()))).toBe('p1');
  });

  it('leaves nothing behind of a method that failed, even when the caller goes on', () => {
    const store = seeded();
    store.tx(w => {
      try {
        w.createTask({ id: 't1', projectId: 'p1', role: 'coder', title: 'T', brief: 'B', acceptance: 'A', createdAt: NOW, dependsOn: ['nope'] });
      } catch {
        // Going on is what an agent tool that reports the error does.
      }
      progress(w, 'went on');
    });
    expect(store.read.task('t1')).toBeNull();
    expect(store.read.latestSeq()).toBe(1);
  });

  it('refuses nested and async transactions', async () => {
    const store = open();
    expect(() => store.tx(() => store.tx(() => 1))).toThrow('nest');

    const later = (async (w: Writer) => {
      w.createProject(newProject('p1'));
      await Promise.resolve();
      w.createProject(newProject('p2'));
    }) as unknown as (w: Writer) => number;
    expect(() => store.tx(later)).toThrow('async');
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(store.read.projects()).toEqual([]);
  });

  it('stops the writer when the transaction is over', () => {
    const store = open();
    let kept: Writer | undefined;
    store.tx(w => { kept = w; });
    const { createProject } = kept as Writer;
    expect(() => createProject(newProject())).toThrow('own transaction');
    store.tx(() => expect(() => kept?.projects()).toThrow('own transaction'));
    expect(store.read.projects()).toEqual([]);
  });
});

describe('reads during a write', () => {
  it('shows the last commit to two readers until the transaction is stored', () => {
    const path = join(tempDir(), 'test.db');
    const store = open(path);
    const outside = new Database(path, { readonly: true });
    try {
      store.tx(w => w.createProject(newProject('p1')));
      const count = () => outside.prepare('SELECT count(*) FROM projects').pluck().get();
      store.tx(w => {
        w.createProject(newProject('p2'));
        expect(w.projects()).toHaveLength(2);
        expect(store.read.projects()).toHaveLength(1);
        expect(store.read.overview(NOW).projects).toHaveLength(1);
        expect(count()).toBe(1);
      });
      expect(store.read.projects()).toHaveLength(2);
      expect(count()).toBe(2);
    } finally {
      outside.close();
    }
  });
});

describe('subscribers', () => {
  it('calls them after the commit, once per transaction, in order', () => {
    const store = open();
    const calls: StoredEvent[][] = [];
    store.subscribe(events => {
      expect(store.read.latestSeq()).toBe(events.at(-1)?.seq);
      calls.push(events);
    });
    store.tx(w => {
      progress(w, 'a');
      progress(w, 'b');
      expect(calls).toEqual([]);
    });
    store.tx(() => undefined);
    store.tx(w => progress(w, 'c'));
    expect(calls.map(textsOf)).toEqual([['a', 'b'], ['c']]);
    expect(calls.flat()).toEqual(store.read.events(0, 10));
  });

  it('shows every subscriber the same order when one of them writes', () => {
    const store = open();
    const first: number[] = [];
    const second: number[] = [];
    store.subscribe(events => {
      first.push(...events.map(event => event.seq));
      if (textsOf(events).includes('question')) store.tx(w => progress(w, 'answer'));
    });
    store.subscribe(events => second.push(...events.map(event => event.seq)));
    store.tx(w => progress(w, 'question'));
    expect(first).toEqual([1, 2]);
    expect(second).toEqual([1, 2]);
  });

  it('gives a new subscriber only what came after it, also when it joins during a delivery', () => {
    const store = open();
    const late: string[] = [];
    let joined = false;
    store.subscribe(() => {
      if (joined) return;
      joined = true;
      store.tx(w => progress(w, 'already readable'));
      // What the socket does: read what there is, then follow.
      late.push(...textsOf(store.read.events(0, 10)));
      store.subscribe(events => late.push(...textsOf(events)));
    });
    store.tx(w => progress(w, 'first'));
    store.tx(w => progress(w, 'next'));
    expect(late).toEqual(['first', 'already readable', 'next']);
  });

  it('keeps going when one fails, and stops after unsubscribing', () => {
    const onSubscriberError = vi.fn();
    const store = open(undefined, { onSubscriberError });
    const seen = vi.fn();
    store.subscribe(() => { throw new Error('bad'); });
    const stop = store.subscribe(seen);
    expect(store.tx(w => progress(w, 'a'))).toBe(1);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(onSubscriberError).toHaveBeenCalledWith(new Error('bad'));
    stop();
    store.tx(w => progress(w, 'b'));
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('events', () => {
  it('refuses a payload that does not match, and stores nothing', () => {
    const store = open();
    expect(() => store.tx(w => emit(w, 'task.progress', { taskId: 't1' } as never))).toThrow('schema');
    expect(() => store.tx(w => emit(w, 'turn.text', { turnId: 'u1', block: 'b', text: 'x', final: false }))).toThrow('session');
    expect(store.read.latestSeq()).toBe(0);
  });

  it('drops fields that no view has, such as the idempotency key of a message', () => {
    const store = seeded();
    store.tx(w => emit(w, 'message.created', { message: w.createMessage(newMessage('m1')).message }));
    expect(JSON.stringify(store.read.events(0, 10))).not.toContain('key-m1');
  });

  it('pages without gaps', () => {
    const store = open();
    store.tx(w => { for (const text of 'abcde') progress(w, text); });
    expect(textsOf(store.read.events(1, 2))).toEqual(['b', 'c']);
    expect(textsOf(store.read.events(3, 10))).toEqual(['d', 'e']);
  });
});

describe('the file', () => {
  it('keeps data and epoch over a restart, and gives another file another epoch', () => {
    const dir = tempDir();
    const path = join(dir, 'test.db');
    const first = open(path);
    first.tx(w => w.createProject(newProject()));
    first.close();
    first.close();
    expect(existsSync(`${path}-wal`)).toBe(false);

    const second = open(path);
    expect(second.epoch).toBe(first.epoch);
    expect(second.read.projects()).toHaveLength(1);
    second.close();

    const backup = join(dir, 'backup.db');
    copyFileSync(path, backup);
    rmSync(path);
    copyFileSync(backup, path);
    const restored = open(path);
    expect(restored.epoch).not.toBe(first.epoch);
    expect(restored.read.projects()).toHaveLength(1);
    expect(open().epoch).not.toBe(first.epoch);
  });

  it('comes back complete after the program was killed in the middle of a transaction', () => {
    const path = join(tempDir(), 'test.db');
    const script = `
      const { writeSync } = await import('node:fs');
      const { openStore } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../index.ts')).href)});
      const store = openStore(process.argv[1]);
      const project = id => ({ id, name: id, rootPath: id, baseBranch: 'main', createdAt: 1, config: { found: false, gates: [], hash: null, error: null } });
      store.tx(w => { w.createProject(project('kept')); w.emit({ type: 'project.removed', payload: { projectId: 'kept' }, at: 1, projectId: 'kept' }); });
      store.tx(w => {
        w.createProject(project('lost'));
        w.emit({ type: 'project.removed', payload: { projectId: 'lost' }, at: 1, projectId: 'lost' });
        writeSync(1, store.epoch);
        process.kill(process.pid, 'SIGKILL');
        while (true);
      });`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, path], { encoding: 'utf8', timeout: 10_000 });
    expect(child.stderr).toBe('');
    expect(child.status).not.toBe(0);
    expect(existsSync(`${path}-wal`)).toBe(true);

    const store = open(path);
    expect(store.read.projects().map(p => p.id)).toEqual(['kept']);
    expect(store.read.latestSeq()).toBe(1);
    expect(store.epoch).toBe(child.stdout);
    store.tx(w => w.createProject(newProject('lost')));
    expect(store.read.projects()).toHaveLength(2);
  });

  it('runs under plain Node, as the daemon does', () => {
    const url = pathToFileURL(join(import.meta.dirname, '../index.ts')).href;
    const script = `const { openStore } = await import(${JSON.stringify(url)}); const s = openStore(process.argv[1]); console.log(s.read.settings().general.keepAwake); s.close();`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script, join(tempDir(), 'x.db')], { encoding: 'utf8', timeout: 10_000 });
    expect(out.trim()).toBe('true');
  });
});

describe('migrations', () => {
  const fresh = () => new Database(join(tempDir(), 'm.db'));
  const versions = (db: Database.Database) => db.prepare('SELECT version FROM schema_version ORDER BY version').pluck().all();
  const extra = (sql: string) => [...migrations, { version: migrations.length + 1, name: 'extra', sql }];

  it('applies each step once and keeps the data', () => {
    const db = fresh();
    try {
      migrate(db);
      db.exec("INSERT INTO settings VALUES ('k', '1')");
      const steps = extra('ALTER TABLE settings ADD COLUMN note TEXT');
      migrate(db, steps);
      migrate(db, steps);
      expect(versions(db)).toEqual(steps.map(step => step.version));
      expect(db.prepare('SELECT key, note FROM settings').all()).toEqual([{ key: 'k', note: null }]);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(() => migrate(db)).toThrow('newer version');
    } finally {
      db.close();
    }
  });

  it('undoes a step that fails, or that breaks references', () => {
    const db = fresh();
    try {
      migrate(db);
      expect(() => migrate(db, extra('CREATE TABLE half (id TEXT); SELECT * FROM nowhere'))).toThrow('nowhere');
      expect(() => migrate(db, extra("INSERT INTO task_deps VALUES ('x', 'y')"))).toThrow('broken references');
      expect(versions(db)).toEqual(migrations.map(step => step.version));
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'half'").get()).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
