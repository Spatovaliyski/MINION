import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_SLUG, KEEP_CANCELLED_FOLDER_MS, OrcError, STORAGE_CHECK_MS, storageKindSchema, type EventType, type Id, type Ms, type StorageKind, type StorageView } from '@orc/contracts';
import { asideOf } from '@orc/git';
import type { Core } from '../core.ts';
import { startsHere } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { createAgentTemp } from './agentTemp.ts';
import { measureTree, namesIn } from './diskTree.ts';
import { cleanSetupFiles, taskFolders } from './taskFiles.ts';

/** A folder that could not be given back, for example because it is open in an editor. */
const RETRY_FOLDER_MS: Ms = 6 * 3_600_000;
/** With many large task folders, reading takes minutes. It should not keep the disk busy more than a tenth of the time. */
const REST_FACTOR = 9;
/** Only for a Git command that is just finishing. Everything else stops at once. */
const STOP_GRACE_MS: Ms = 1_000;
/**
 * Above the limit, these can make room: an account has nothing to do any more, a folder is gone, or the
 * limit is lower and the cleanup may take more. Everything waits, so it should not wait for the next look.
 */
const CAN_MAKE_ROOM: ReadonlySet<EventType> = new Set(['settings.updated', 'turn.ended', 'task.state', 'task.updated']);

export interface StorageOptions {
  /** For tests, which can't fill gigabytes. */
  gbBytes?: number;
}

export interface StorageParts {
  core: Core;
  /** Whether a turn, check or sign-in of this account is going on. */
  isInUse(accountId: Id): boolean;
  /** Gives the folder of a task back, with its work safe on its branch, or refuses. */
  discard(taskId: Id): Promise<void>;
  /** Work that had to wait may start, or the other way round. */
  onChange(): void;
  options?: StorageOptions;
}

export interface Storage {
  handlers: Handlers;
  /** The limit in GB while the files of the app take more than that, else null. */
  exceededGb(): number | null;
  start(): void;
  stop(): Promise<void>;
}

interface Sizes {
  bytes: Map<StorageKind, number>;
  /** Each folder of a task or check. */
  folders: Map<string, number>;
}

const MEASURED_APART = new Set(['worktrees', 'scratch', 'trash']);
const kindOf = (name: string): StorageKind =>
  name === 'accounts' || name === 'programs' || name === 'logs' ? name : name.startsWith(`${APP_SLUG}.db`) ? 'database' : 'other';

/** Without the programs: the owner asked for them, and no cleanup may take them, so they must not stop any work. */
const totalOf = ({ bytes }: Sizes): number => [...bytes].reduce((sum, [kind, size]) => (kind === 'programs' ? sum : sum + size), 0);

/** What the app keeps on the disk: measures it, deletes what nobody needs any more, and knows when it is too much. */
export const createStorage = ({ core, isInUse, discard, onChange, options = {} }: StorageParts): Storage => {
  const { store, clock, log, dataDir } = core;
  const { gbBytes = 1024 ** 3 } = options;
  const temp = createAgentTemp(core, isInUse);
  const closing = new AbortController();
  const { signal } = closing;
  /** When the folder of a task was last refused. */
  const refused = new Map<Id, Ms>();

  /** As they were after the last cleanup. */
  let sizes: Sizes | null = null;
  let measuredAt: Ms | null = null;
  let lastCleanup: StorageView['lastCleanup'] = null;
  let job: Promise<void> | null = null;
  let isDue = true;
  /** The owner has asked for a cleanup that hasn't begun. */
  let isAsked = false;
  /** Something happened during a round that it may not have seen. */
  let isAgain = false;
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe = () => {};

  const exceededBy = (current: Sizes | null): number | null => {
    const { diskLimitGb } = store.read.settings().general;
    return current !== null && diskLimitGb !== null && totalOf(current) > diskLimitGb * gbBytes ? diskLimitGb : null;
  };

  const measure = async (): Promise<Sizes> => {
    const folders = new Map<string, number>();
    for (const dir of await taskFolders(core)) folders.set(dir, (await measureTree(dir, signal)).bytes);
    const bytes = new Map<StorageKind, number>([['agent_temp', await temp.measure(signal)]]);
    const add = (kind: StorageKind, size: number): void => void bytes.set(kind, (bytes.get(kind) ?? 0) + size);
    for (const size of folders.values()) add('worktrees', size);
    // The owner may have put the folders of tasks somewhere else inside the data folder.
    const counted = new Set(folders.keys());
    for (const name of await namesIn(dataDir)) {
      if (!MEASURED_APART.has(name)) add(kindOf(name), (await measureTree(path.join(dataDir, name), signal, counted)).bytes);
    }
    return { bytes, folders };
  };

  /** Its work goes to its branch first, and one with work that can't be stored is kept. */
  const cleanCancelled = async (everything: boolean): Promise<Map<string, number>> => {
    const freed = new Map<string, number>();
    for (const { id, projectId, worktree, updatedAt } of store.read.tasks({ states: ['cancelled'] })) {
      signal.throwIfAborted();
      if (!startsHere(store.read, projectId)) continue;
      const now = clock();
      if (worktree === null || store.read.openTaskSession(id) !== null) continue;
      if (!everything && (now - updatedAt < KEEP_CANCELLED_FOLDER_MS || now - (refused.get(id) ?? -Infinity) < RETRY_FOLDER_MS)) continue;
      // On a drive that isn't connected. Without its folder, the task would forget where its work is.
      if (!existsSync(path.dirname(worktree))) continue;
      const [folder, aside] = [await measureTree(worktree, signal), await measureTree(asideOf(worktree), signal)];
      const bytes = folder.bytes + aside.bytes;
      try {
        await discard(id);
        refused.delete(id);
        freed.set(`task ${id}`, bytes);
      } catch (error) {
        signal.throwIfAborted();
        refused.set(id, now);
        log('warn', 'The folder of a cancelled task was kept', { taskId: id, dir: worktree, ...describeError(error) });
      }
    }
    return freed;
  };

  const clean = async (current: Sizes, isForced: boolean): Promise<void> => {
    const removed = new Map<string, number>();
    const take = (kind: StorageKind, freed: Iterable<[string, number]>): void => {
      for (const [what, bytes] of freed) {
        if (bytes > 0) removed.set(what, bytes);
        current.bytes.set(kind, Math.max(0, (current.bytes.get(kind) ?? 0) - bytes));
      }
    };
    try {
      take('agent_temp', await temp.clean(isForced || exceededBy(current) !== null, signal));
      const setup = await cleanSetupFiles(core, signal);
      take('other', [['setup notes', setup.notes]]);
      take('logs', [['setup logs', setup.logs]]);
      for (const [task, bytes] of await cleanCancelled(isForced)) if (bytes > 0) removed.set(task, bytes);
    } finally {
      // The folders of merged and closed tasks and of checks go without this cleanup, so what is still there counts.
      for (const dir of current.folders.keys()) if (!existsSync(dir)) current.folders.delete(dir);
      current.bytes.set('worktrees', [...current.folders.values()].reduce((sum, size) => sum + size, 0));
      const freedBytes = Math.round([...removed.values()].reduce((sum, bytes) => sum + bytes, 0));
      if (freedBytes > 0) log('info', 'Cleaned up', { freedBytes, removed: Object.fromEntries([...removed].map(([what, bytes]) => [what, Math.round(bytes)])) });
      // One that nobody asked for and that found nothing would hide what the one before gave back.
      if (freedBytes > 0 || isForced || lastCleanup === null) lastCleanup = { at: clock(), freedBytes };
    }
  };

  const round = async (): Promise<void> => {
    let next = sizes;
    // Either way: the clock can have been set back.
    if (next === null || isDue || (isAsked && Math.abs(clock() - (measuredAt ?? 0)) >= STORAGE_CHECK_MS)) {
      isDue = false;
      next = await measure();
      measuredAt = clock();
    }
    const before = exceededBy(sizes);
    const isForced = isAsked;
    isAsked = false;
    try {
      await clean(next, isForced);
    } finally {
      // Not before: what a cleanup is about to delete must not stop any work.
      sizes = next;
      if (!signal.aborted && exceededBy(sizes) !== before) onChange();
    }
  };

  /** Never two at once. Whoever asks while one runs gets the end of that, and of a cleanup it asked for. */
  const run = (): Promise<void> =>
    (job ??= (async () => {
      do {
        isAgain = false;
        await round();
      } while (isAsked || isAgain);
    })().finally(() => {
      job = null;
      // After a failure: the one who asked was told, and nothing should be deleted later because of it.
      isAsked = false;
    }));

  const runQuietly = (): Promise<void> =>
    run().catch((error: unknown) => {
      if (!signal.aborted) log('error', 'Measuring or cleaning up the files of the app failed', describeError(error));
    });

  const tick = async (): Promise<void> => {
    isDue = true;
    const from = performance.now();
    await runQuietly();
    if (signal.aborted) return;
    timer = setTimeout(tick, Math.max(STORAGE_CHECK_MS, REST_FACTOR * (performance.now() - from)));
    timer.unref();
  };

  const view = (): StorageView => {
    const { diskLimitGb } = store.read.settings().general;
    return {
      measuredAt: sizes && measuredAt,
      totalBytes: sizes ? Math.round(totalOf(sizes)) : 0,
      limitBytes: diskLimitGb === null ? null : diskLimitGb * gbBytes,
      parts: storageKindSchema.options.map(kind => ({ kind, bytes: Math.round(sizes?.bytes.get(kind) ?? 0) })),
      lastCleanup,
      busy: job !== null,
    };
  };

  return {
    exceededGb: () => exceededBy(sizes),
    handlers: {
      storage: view,
      cleanStorage: async () => {
        isAsked = true;
        await run();
        return view();
      },
    },
    start: () => {
      unsubscribe = store.subscribe(events => {
        if (!events.some(({ type }) => CAN_MAKE_ROOM.has(type)) || exceededBy(sizes) === null) return;
        isAgain = true;
        void runQuietly();
      });
      void tick();
    },
    stop: async () => {
      closing.abort(new OrcError('expired', 'The app was closed'));
      unsubscribe();
      clearTimeout(timer);
      if (!job) return;
      let grace: NodeJS.Timeout | undefined;
      await Promise.race([job.catch(() => {}), new Promise(resolve => (grace = setTimeout(resolve, STOP_GRACE_MS)))]);
      clearTimeout(grace);
    },
  };
};
