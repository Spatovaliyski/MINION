import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentTempName, KEEP_AGENT_TEMP_MS, KEEP_CANCELLED_FOLDER_MS, OrcError, STORAGE_CHECK_MS, type Id, type Platform, type StorageKind, type StorageView, type TaskEvent } from '@orc/contracts';
import { openStore } from '@orc/db';
import type { Core } from '../core.ts';
import { step } from '../tasks/steps.ts';
import { measureTree, removeTree } from './diskTree.ts';
import { createStorage, type Storage } from './storage.ts';

let dir: string;
let dataDir: string;
let core: Core;
let storage: Storage;
let offset: number;
let logs: string[];
let changes: number;
/** Accounts that are in use, or a test's own way of saying so. */
let isInUse: (id: Id) => boolean;
let discard: (id: Id) => Promise<void>;
let discarded: Id[];
const never = new AbortController().signal;

const open = (gbBytes = 1024 ** 3): Storage =>
  createStorage({ core, isInUse: id => isInUse(id), discard: id => discard(id), onChange: () => void changes++, options: { gbBytes } });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orc-storage-'));
  dataDir = path.join(dir, 'data');
  mkdirSync(dataDir);
  [offset, changes, logs, discarded] = [0, 0, [], []];
  const store = openStore(path.join(dataDir, 'minion.db'));
  core = {
    store,
    platform: {} as Platform,
    clock: () => Date.now() + offset,
    newId: () => crypto.randomUUID(),
    log: (level, message, data) => void logs.push(`${level} ${message} ${JSON.stringify(data)}`),
    dataDir,
  };
  isInUse = () => false;
  // As the real one: the folder goes, then the task forgets it.
  discard = async id => {
    discarded.push(id);
    rmSync(store.read.task(id)!.worktree!, { recursive: true, force: true });
    store.tx(w => w.updateTask(id, { worktree: null }, core.clock()));
  };
  storage = open();
});
afterEach(async () => {
  await storage.stop();
  core.store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const put = (file: string, size = 100): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, 'x'.repeat(size));
  return file;
};
const addAccount = (id: Id, provider: 'claude' | 'codex' = 'claude'): string => {
  core.store.tx(w => w.createAccount({ id, alias: id, provider, auth: 'subscription', homeDir: path.join(dataDir, 'accounts', id), sandbox: 'ready', createdAt: 1 }));
  const temp = path.join(dataDir, 'scratch', agentTempName({ provider, id }));
  mkdirSync(temp, { recursive: true });
  return temp;
};
const addProject = (id = 'p'): void =>
  core.store.tx(w => void w.createProject({ id, name: id, rootPath: path.join(dir, id), baseBranch: 'main', config: { found: false, gates: [], hash: null, error: null }, createdAt: 1 }));
const addTask = (id: Id, worktree: string | null, events: TaskEvent[] = [], projectId = 'p'): void =>
  core.store.tx(w => {
    if (!w.role(projectId, 'backend')) w.saveRole(projectId, 'backend', { title: 'B', access: 'write', instructions: '', bindings: [] });
    w.createTask({ id, projectId, role: 'backend', title: id, brief: 'b', acceptance: 'a', priority: 0, createdAt: core.clock() });
    w.updateTask(id, { worktree }, core.clock());
    for (const event of events) step(w, id, event, core.clock());
  });
const limit = (diskLimitGb: number | null) =>
  core.store.tx(w => {
    w.saveSettings({ general: { diskLimitGb } });
    w.emit({ type: 'settings.updated', payload: { settings: w.settings() }, projectId: null, at: core.clock() });
  });
const view = () => storage.handlers.storage!({} as never, {} as never) as StorageView;
const cleanNow = async () => (await storage.handlers.cleanStorage!({} as never, {} as never)) as StorageView;
const isIdle = async () => {
  for (let i = 0; view().busy; i++) {
    if (i > 2000) throw new Error('Still busy');
    await sleep(5);
  }
  return view();
};
/** A round that nobody asked for. */
const look = async () => {
  await storage.stop();
  storage = open();
  storage.start();
  return isIdle();
};
const bytesOf = (kind: StorageKind, { parts } = view()) => parts.find(part => part.kind === kind)!.bytes;

describe('reading and deleting a folder', () => {
  it('neither follows nor counts links, and deletes them without what they lead to', async () => {
    const mine = put(path.join(dir, 'owner', 'photo.jpg'), 5000);
    const tree = path.join(dir, 'tree');
    put(path.join(tree, 'a', 'b', 'c.txt'), 30);
    put(path.join(tree, 'd.txt'), 12);
    symlinkSync(path.dirname(mine), path.join(tree, 'a', 'link'), 'junction');
    symlinkSync(path.join(dir, 'nowhere'), path.join(tree, 'dangling'), 'junction');
    expect((await measureTree(tree, never)).bytes).toBe(42);
    expect((await measureTree(path.join(tree, 'a', 'link'), never)).bytes).toBe(0);
    expect(await removeTree(path.join(tree, 'a', 'link'), never)).toBe(0);
    symlinkSync(path.dirname(mine), path.join(tree, 'a', 'link'), 'junction');
    expect(await removeTree(tree, never)).toBe(42);
    expect(existsSync(tree)).toBe(false);
    expect(readFileSync(mine, 'utf8')).toHaveLength(5000);
  });

  it('counts a file with several names by its share, as pnpm makes them', async () => {
    const store = put(path.join(dir, 'pnpm-store', 'package'), 900);
    for (const name of ['one', 'two']) {
      mkdirSync(path.join(dir, name));
      linkSync(store, path.join(dir, name, 'package'));
    }
    expect((await measureTree(path.join(dir, 'one'), never)).bytes).toBe(300);
  });

  it('takes a missing folder for an empty one, and stops when it is told to', async () => {
    expect(await measureTree(path.join(dir, 'none'), never)).toEqual({ bytes: 0, changedAt: 0 });
    expect(await removeTree(path.join(dir, 'none'), never)).toBe(0);
    await expect(measureTree(dir, AbortSignal.abort())).rejects.toThrow();
    await expect(removeTree(dataDir, AbortSignal.abort())).rejects.toThrow();
    expect(existsSync(dataDir)).toBe(true);
  });
});

describe('temporary files of agents', () => {
  it('deletes sessions nothing changed in for a day, and keeps the newer ones beside them', async () => {
    const temp = addAccount('one');
    const session = (name: string) => path.join(temp, 'claude', 'C--work', name);
    put(path.join(session('old'), 'tasks', 'a.output'));
    put(path.join(session('mixed'), 'first.txt'));
    put(path.join(temp, 'npm-cache', 'x'));
    offset = KEEP_AGENT_TEMP_MS - 60_000;
    expect((await look()).lastCleanup).toMatchObject({ freedBytes: 0 });
    expect(bytesOf('agent_temp')).toBe(300);

    // The clock of the test runs ahead of the one of the disk.
    offset = KEEP_AGENT_TEMP_MS + 60_000;
    const recent = new Date(core.clock() - 1000);
    utimesSync(path.join(session('mixed'), 'first.txt'), recent, recent);
    expect((await look()).lastCleanup).toMatchObject({ freedBytes: 200 });
    expect(readdirSync(path.join(temp, 'claude', 'C--work'))).toEqual(['mixed']);
    expect(readdirSync(temp)).toEqual(['claude']);
    expect(bytesOf('agent_temp')).toBe(100);
    expect(logs.filter(line => line.startsWith('info'))).toEqual([expect.stringMatching(/Cleaned up .*"freedBytes":200.*"t-one":200/)]);
  });

  it('empties every account that is idle when the owner asks, and none that is in use', async () => {
    const [idle, busy, codex] = [addAccount('idle'), addAccount('busy'), addAccount('cx', 'codex')];
    for (const temp of [idle, busy, codex]) put(path.join(temp, 'claude', 'C--work', 'session', 'x'));
    isInUse = id => id === 'busy';
    expect((await cleanNow()).lastCleanup).toMatchObject({ freedBytes: 200 });
    expect(existsSync(path.join(busy, 'claude', 'C--work', 'session', 'x'))).toBe(true);
    // The folders themselves stay: a turn may be about to start in them.
    expect([existsSync(idle), existsSync(codex)]).toEqual([true, true]);
    expect(await measureTree(idle, never)).toMatchObject({ bytes: 0 });

    // Not even what is old.
    offset = 10 * KEEP_AGENT_TEMP_MS;
    await look();
    expect(existsSync(path.join(busy, 'claude', 'C--work', 'session', 'x'))).toBe(true);
  });

  it('stops as soon as a turn starts on the account', async () => {
    const temp = addAccount('one');
    for (const name of ['a', 'b', 'c']) put(path.join(temp, name, 'x'));
    // Starts right after the first one was moved away.
    isInUse = () => readdirSync(temp).length < 3;
    await cleanNow();
    expect(readdirSync(temp)).toHaveLength(2);
    for (const name of readdirSync(temp)) expect(existsSync(path.join(temp, name, 'x'))).toBe(true);
    expect(readdirSync(path.join(dataDir, 'trash'))).toEqual([]);
  });

  it('never reaches files of the owner through a link that an agent put there', async () => {
    const mine = put(path.join(dir, 'owner', 'claude', 'C--work', 'letters', 'letter.txt'));
    const temp = addAccount('one');
    rmSync(temp, { recursive: true });
    symlinkSync(path.join(dir, 'owner'), temp, 'junction');
    const second = addAccount('two');
    symlinkSync(path.join(dir, 'owner'), path.join(second, 'claude'), 'junction');
    offset = 2 * KEEP_AGENT_TEMP_MS;
    await cleanNow();
    expect(existsSync(mine)).toBe(true);
    expect(bytesOf('agent_temp')).toBe(0);
  });

  it('deletes what is left of removed accounts and of a crash, but nothing it does not know', async () => {
    const gone = addAccount('gone');
    put(path.join(gone, 'x'));
    core.store.tx(w => w.removeAccount('gone', 1));
    put(path.join(dataDir, 'trash', 't-gone~1', 'half', 'x'));
    put(path.join(dataDir, 'scratch', 'sandbox-check-abc', 'inside.txt'));
    put(path.join(dataDir, 'sandbox-check-abc.txt'));
    const unknown = put(path.join(dataDir, 'scratch', 'something-else', 'x'));
    expect((await cleanNow()).lastCleanup).toMatchObject({ freedBytes: 200 });
    // A test of the sandbox may be running.
    expect(existsSync(path.join(dataDir, 'sandbox-check-abc.txt'))).toBe(true);
    offset = 2 * KEEP_AGENT_TEMP_MS;
    expect((await cleanNow()).lastCleanup).toMatchObject({ freedBytes: 200 });
    expect(readdirSync(path.join(dataDir, 'scratch'))).toEqual(['something-else']);
    expect(existsSync(unknown)).toBe(true);
  });
});

describe('what a cleanup must not touch or hold up', () => {
  it('leaves files alone that only lie where it puts its own', async () => {
    const strange = put(path.join(dataDir, 'trash', 'letters', 'letter.txt'));
    const named = put(path.join(dataDir, 'trash', 'letters~old', 'letter.txt'));
    await cleanNow();
    expect([existsSync(strange), existsSync(named)]).toEqual([true, true]);

    // Nor does it move anything into a folder of the owner that this has become a link to.
    rmSync(path.join(dataDir, 'trash'), { recursive: true });
    const owner = path.dirname(put(path.join(dir, 'owner', 'photo.jpg')));
    symlinkSync(owner, path.join(dataDir, 'trash'), 'junction');
    const temp = addAccount('one');
    put(path.join(temp, 'old', 'x'));
    await cleanNow();
    expect([readdirSync(owner), readdirSync(temp)]).toEqual([['photo.jpg'], ['old']]);
  });

  it('deletes links in every place where a session can be, and nothing behind them', async () => {
    const mine = put(path.join(dir, 'owner', 'sub', 'letter.txt'));
    const temp = addAccount('one');
    for (const place of ['link', 'claude/place', 'claude/C--work/session', 'folder/node_modules']) {
      const link = path.join(temp, place);
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(path.join(dir, 'owner'), link, 'junction');
    }
    await cleanNow();
    expect(readdirSync(temp)).toEqual(['claude']);
    expect(readdirSync(path.join(temp, 'claude'))).toEqual(['C--work']);
    expect(readdirSync(path.join(temp, 'claude', 'C--work'))).toEqual([]);
    expect(existsSync(mine)).toBe(true);
  });

  it('answers while it moves hundreds of files that lie side by side', async () => {
    const temp = addAccount('one');
    for (let i = 0; i < 300; i++) writeFileSync(path.join(temp, `${i}`), 'x');
    let turns = 0;
    let isOver = false;
    const count = (): void => {
      turns++;
      if (!isOver) setImmediate(count);
    };
    count();
    const askedIn = new Set<number>();
    isInUse = () => {
      askedIn.add(turns);
      return false;
    };
    await cleanNow();
    isOver = true;
    expect(readdirSync(temp)).toEqual([]);
    // Each file in a turn of its own. How long that takes depends on the computer.
    expect(askedIn.size).toBeGreaterThan(200);
  });
});

describe('folders of tasks', () => {
  it('does not take a drive that is away for a folder that is gone', async () => {
    addProject();
    addTask('t1', path.join(dir, 'usb', 't1'), [{ t: 'cancelled' }]);
    await cleanNow();
    expect(discarded).toEqual([]);
    put(path.join(dir, 'usb', 't1', 'work.txt'));
    await cleanNow();
    expect(discarded).toEqual(['t1']);
  });

  it('counts only its own in a folder of the owner, and those of removed projects too', async () => {
    const elsewhere = path.join(dir, 'elsewhere');
    put(path.join(elsewhere, 'holiday', 'film.mp4'), 9999);
    addProject();
    addProject('removed');
    addTask('t1', path.join(elsewhere, 't1'));
    addTask('t2', path.join(elsewhere, 't2'), [], 'removed');
    core.store.tx(w => w.archiveProject('removed', 1));
    put(path.join(dataDir, 'setup', 't2.json'), 7);
    put(path.join(elsewhere, 't1', 'a.txt'), 10);
    put(path.join(elsewhere, 't2', 'a.txt'), 20);
    put(path.join(elsewhere, 'check1', 'a.txt'), 40);
    mkdirSync(path.join(dataDir, 'checks'));
    writeFileSync(path.join(dataDir, 'checks', 'check1.json'), JSON.stringify({ dir: path.join(elsewhere, 'check1') }));
    put(path.join(dataDir, 'worktrees', 'inside', 'a.txt'), 80);
    put(path.join(dataDir, 'accounts', 'a', 'chat.jsonl'), 3);
    put(path.join(dataDir, 'logs', 'daemon.log'), 4);
    put(path.join(dataDir, 'programs', 'codex', '1.0.0', 'codex.exe'), 5);
    const { parts, totalBytes, measuredAt } = await cleanNow();
    expect(parts.map(({ kind }) => kind)).toEqual(['worktrees', 'agent_temp', 'accounts', 'programs', 'logs', 'database', 'other']);
    expect([bytesOf('worktrees'), bytesOf('accounts'), bytesOf('programs'), bytesOf('logs')]).toEqual([150, 3, 5, 4]);
    expect(bytesOf('database')).toBeGreaterThan(1000);
    // The programs are shown, but don't count towards the limit.
    expect(totalBytes).toBe(parts.reduce((sum, { bytes }) => sum + bytes, 0) - 5);
    expect(measuredAt).not.toBeNull();
    expect(existsSync(path.join(elsewhere, 't2', 'a.txt'))).toBe(true);
  });

  it('gives back only those of cancelled tasks, after a week or when the owner asks', async () => {
    addProject();
    const states: Record<string, TaskEvent['t'][]> = {
      ready: [],
      running: ['dispatched'],
      verifying: ['dispatched', 'submitted'],
      review: ['dispatched', 'submitted', 'gates_passed'],
      merging: ['dispatched', 'submitted', 'gates_passed', 'merge_approved'],
      cancelled: ['cancelled'],
    };
    const folder = (name: string) => path.join(dataDir, 'worktrees', name);
    for (const [name, events] of Object.entries(states)) {
      put(path.join(folder(name), 'work.txt'));
      addTask(name, folder(name), events.map(t => ({ t }) as TaskEvent));
    }
    expect(bytesOf('worktrees', await look())).toBe(600);
    expect(discarded).toEqual([]);
    offset = KEEP_CANCELLED_FOLDER_MS + 60_000;
    expect(await look()).toMatchObject({ lastCleanup: { freedBytes: 100 } });
    expect(discarded).toEqual(['cancelled']);
    expect(bytesOf('worktrees')).toBe(500);

    put(path.join(folder('soon'), 'work.txt'));
    addTask('soon', folder('soon'), [{ t: 'cancelled' }]);
    await look();
    expect(discarded).toEqual(['cancelled']);
    await cleanNow();
    expect(discarded).toEqual(['cancelled', 'soon']);
    for (const name of Object.keys(states)) expect([name, existsSync(folder(name))]).toEqual([name, name !== 'cancelled']);
  });

  it('keeps one that is refused, says so, and does not try again all the time', async () => {
    addProject();
    const folder = path.join(dataDir, 'worktrees', 't1');
    put(path.join(folder, 'work.txt'));
    addTask('t1', folder, [{ t: 'cancelled' }]);
    let tries = 0;
    discard = async () => {
      tries++;
      throw new OrcError('busy', 'Another program still uses this folder');
    };
    offset = 2 * KEEP_CANCELLED_FOLDER_MS;
    expect(await cleanNow()).toMatchObject({ lastCleanup: { freedBytes: 0 } });
    expect(bytesOf('worktrees')).toBe(100);
    expect(logs).toEqual([expect.stringMatching(/warn .* was kept .*Another program/)]);
    limit(null);
    limit(5);
    await isIdle();
    expect(tries).toBe(1);
    await cleanNow();
    expect(tries).toBe(2);
  });

  it('deletes notes and logs of a setup when the folder and the task are over', async () => {
    addProject();
    addTask('open', path.join(dataDir, 'worktrees', 'open'));
    addTask('waiting', null);
    addTask('over', null, [{ t: 'cancelled' }]);
    for (const id of ['open', 'waiting', 'over', 'unknown']) {
      put(path.join(dataDir, 'setup', `${id}.json`));
      put(path.join(dataDir, 'logs', 'setup', `${id}.log`));
    }
    await look();
    expect(readdirSync(path.join(dataDir, 'setup')).sort()).toEqual(['open.json', 'unknown.json']);
    expect(readdirSync(path.join(dataDir, 'logs', 'setup')).sort()).toEqual(['open.log', 'unknown.log', 'waiting.log']);
  });
});

describe('the limit', () => {
  /** The database alone takes some hundred kilobytes, so this is far above it. */
  const GB = 1_000_000;
  beforeEach(() => (storage = open(GB)));
  const start = async () => {
    storage.start();
    await isIdle();
  };

  it('counts what a cleanup leaves, and a changed setting at once', async () => {
    put(path.join(dataDir, 'accounts', 'a', 'chat.jsonl'), 7 * GB);
    expect(storage.exceededGb()).toBeNull();
    await start();
    expect(storage.exceededGb()).toBeNull();
    expect(view()).toMatchObject({ limitBytes: 20 * GB });
    limit(5);
    expect(storage.exceededGb()).toBe(5);
    await isIdle();
    limit(null);
    expect(storage.exceededGb()).toBeNull();
    expect(view()).toMatchObject({ limitBytes: null });
    limit(6);
    expect(storage.exceededGb()).toBe(6);
    // Chats are never deleted to get below it.
    await isIdle();
    expect(existsSync(path.join(dataDir, 'accounts', 'a', 'chat.jsonl'))).toBe(true);
  });

  it('makes room with new temporary files, which does not stop any work', async () => {
    limit(5);
    const temp = addAccount('one');
    put(path.join(temp, 'fresh', 'x'), 7 * GB);
    await start();
    expect(readdirSync(temp)).toEqual([]);
    expect([storage.exceededGb(), changes]).toEqual([null, 0]);
  });

  it('says when work has to wait and when it may go on', async () => {
    limit(5);
    const temp = addAccount('one');
    put(path.join(temp, 'fresh', 'x'), 7 * GB);
    isInUse = () => true;
    await start();
    expect([storage.exceededGb(), changes]).toEqual([5, 1]);
    isInUse = () => false;
    await cleanNow();
    expect([storage.exceededGb(), changes]).toEqual([null, 2]);
  });
});

describe('above the limit', () => {
  const GB = 1_000_000;

  it('makes room as soon as an account has nothing to do any more', async () => {
    storage = open(GB);
    limit(5);
    const temp = addAccount('one');
    put(path.join(temp, 'fresh', 'x'), 7 * GB);
    addProject();
    addTask('t1', null);
    isInUse = () => true;
    storage.start();
    await isIdle();
    expect(storage.exceededGb()).toBe(5);

    isInUse = () => false;
    core.store.tx(w => step(w, 't1', { t: 'cancelled' }, core.clock()));
    await isIdle();
    expect([storage.exceededGb(), changes]).toEqual([null, 2]);
    expect(view().lastCleanup).toMatchObject({ freedBytes: 7 * GB });
  });

  it('keeps what the last cleanup freed when a later one finds nothing', async () => {
    storage = open(GB);
    limit(5);
    put(path.join(dataDir, 'accounts', 'a', 'chat.jsonl'), 7 * GB);
    put(path.join(addAccount('one'), 'fresh', 'x'), 100);
    storage.start();
    expect((await isIdle()).lastCleanup).toMatchObject({ freedBytes: 100 });
    limit(6);
    expect((await isIdle()).lastCleanup).toMatchObject({ freedBytes: 100 });
    expect((await cleanNow()).lastCleanup).toMatchObject({ freedBytes: 0 });
  });
});

describe('when it runs', () => {
  it('measures again only after a while, and never twice at once', async () => {
    const chat = path.join(dataDir, 'accounts', 'chat.jsonl');
    put(chat, 10);
    const [first, second] = await Promise.all([cleanNow(), cleanNow()]);
    expect([bytesOf('accounts', first), bytesOf('accounts', second)]).toEqual([10, 10]);
    put(chat, 50);
    expect(bytesOf('accounts', await cleanNow())).toBe(10);
    offset = STORAGE_CHECK_MS;
    expect(bytesOf('accounts', await cleanNow())).toBe(50);
  });

  it('delays neither the start nor the stop', async () => {
    addProject();
    for (let i = 0; i < 40; i++) for (let k = 0; k < 25; k++) put(path.join(dataDir, 'worktrees', 't1', `${i}`, `${k}`), 1);
    addTask('t1', path.join(dataDir, 'worktrees', 't1'), [{ t: 'cancelled' }]);
    storage.start();
    expect(view()).toMatchObject({ busy: true, measuredAt: null, lastCleanup: null });
    await storage.stop();
    expect(view()).toMatchObject({ busy: false, measuredAt: null });
    expect(discarded).toEqual([]);
    expect(logs).toEqual([]);

    // Not even for a Git command that hangs.
    storage = open();
    discard = () => new Promise(() => {});
    const asked = cleanNow();
    asked.catch(() => {});
    await expect.poll(() => view().busy).toBe(true);
    await sleep(500);
    const from = performance.now();
    await storage.stop();
    expect(performance.now() - from).toBeLessThan(5000);
  });

  it('lets the rest of the daemon go on meanwhile', async () => {
    for (let i = 0; i < 100; i++) for (let k = 0; k < 30; k++) put(path.join(dataDir, 'worktrees', 't1', `${i}`, `${k}`), 1);
    // Counted in turns of the event loop, not in time: a busy PC makes every stretch of work longer.
    let turns = 0;
    let next = setImmediate(function count() {
      turns++;
      next = setImmediate(count);
    });
    await cleanNow();
    clearImmediate(next);
    // A few files at a time, so that 3000 of them take many turns. Read in one go, they would take a handful.
    expect(turns).toBeGreaterThan(500);
  });
});
