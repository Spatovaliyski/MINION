import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { KEEP_PROJECT_COPY_MS, OrcError, type Id, type LinkMessage, type Ms, type ProjectCopy, type ProjectCopyRecord, type Reader, type Sha } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import { describeError } from '../log.ts';
import { measureTree, namesIn } from '../machine/diskTree.ts';
import type { Jobs } from './jobs.ts';
import type { Space } from './space.ts';
import { STAGING } from './staging.ts';

/** In the folder of a computer, beside what it has here of its projects. */
export const QUARANTINE = 'quarantine';
/** Where files for a helper are collected on the main. */
export const COLLECTED = 'files-';

/** Short, because paths in node_modules come close to the limit of Windows by themselves. Ids of another computer never become names. */
export const shortName = (id: Id): string => createHash('sha256').update(id).digest('hex').slice(0, 12);

export interface CopyPlace {
  root: string;
  repo: string;
  worktrees: string;
  /** Folders that are there for one check alone. */
  checks: string;
  /** What says of a folder that it is ready, and which files were put into it. */
  notes: string;
  logs: string;
  /** Files on their way, by job. */
  incoming: string;
}

export interface Copies {
  placeOf(machineId: Id, projectId: Id): CopyPlace;
  /** The repository of a shared project, made when there is none yet. `sample`: any commit of it. */
  open(machineId: Id, projectId: Id, sample: Sha): Promise<string>;
  /** Runs `job` with the copy, which isn't deleted before it has ended. Throws `stale` when it is being deleted. */
  use<T>(machineId: Id, projectId: Id, job: () => Promise<T>): Promise<T>;
  /** All that this main shares now. What is missing goes. */
  share(machineId: Id, projects: LinkMessage<'projects'>['projects']): void;
  /** Ends the work on a copy and deletes it. Resolves when it is gone for good, and rejects when something still holds it. */
  forget(machineId: Id, projectId: Id): Promise<void>;
  /** The owner's wish. It comes again when that main needs it. */
  discard(machineId: Id, projectId: Id): Promise<void>;
  /** After the link has ended: waits for work on all of its copies. The caller deletes the folder. */
  settle(machineId: Id): Promise<void>;
  forgetAll(machineId: Id): void;
  list(): Promise<ProjectCopy[]>;
  /** Deletes what is too old, and what a crash or a program that was still running has left. */
  sweep(): Promise<void>;
  stop(): void;
}

export interface CopiesParts {
  core: Core;
  git: Pick<Git, 'makeCopy'>;
  jobs: Pick<Jobs, 'look'>;
  space: Pick<Space, 'forget'>;
  /** The folder for everything of other computers. */
  folder: string;
  isConnected(machineId: Id): boolean;
  /** That main no longer shares this project with this computer. */
  onForget(machineId: Id, projectId: Id): void;
  /** Whether that main has given this project to another one since, as the new one could prove. */
  isGivenUp(read: Reader, by: Id, projectId: Id, epoch: number): boolean;
}

/** What this computer keeps of the projects of others, as a helper. Each main has a folder of its own, also for the same project. */
export const createCopies = ({ core, git, jobs, space, folder, isConnected, onForget, isGivenUp }: CopiesParts): Copies => {
  const { store, clock, log, platform } = core;
  const users = new Map<string, Set<Promise<unknown>>>();
  const leaving = new Map<string, Promise<void>>();
  /** Repositories that are being made, by their folder. */
  const making = new Map<string, Promise<void>>();
  const sizes = new Map<string, Promise<number>>();
  /** How often each was shared, to see that one came back while it was being deleted. */
  const shares = new Map<string, number>();
  const closing = new AbortController();

  const keyOf = (machineId: Id, projectId: Id): string => `${machineId}/${projectId}`;
  const copyOf = (machineId: Id, projectId: Id): ProjectCopyRecord | null => store.read.projectCopies(machineId).find(copy => copy.projectId === projectId) ?? null;
  const placeOf: Copies['placeOf'] = (machineId, projectId) => {
    const root = path.join(folder, machineId, shortName(projectId));
    const at = (name: string): string => path.join(root, name);
    return { root, repo: at('repo'), worktrees: at('work'), checks: at('checks'), notes: at('notes'), logs: at('logs'), incoming: at('incoming') };
  };
  const isBusy = (machineId: Id, projectId: Id): boolean =>
    (users.get(keyOf(machineId, projectId))?.size ?? 0) > 0 || store.read.openRemoteJobs({ machineId, direction: 'in', projectId }).length > 0;

  const settled = async (key: string): Promise<void> => void (await Promise.allSettled(users.get(key) ?? []));
  /** Deletes the files. The row goes last, so that nothing stays on the disk unseen. */
  const remove = (machineId: Id, projectId: Id, finish: () => void): Promise<void> => {
    const key = keyOf(machineId, projectId);
    const earlier = leaving.get(key);
    const done = (async () => {
      await earlier?.catch(() => {});
      await settled(key);
      await platform.removeDir(placeOf(machineId, projectId).root, folder);
      sizes.delete(key);
      space.forget(machineId);
      finish();
    })();
    leaving.set(key, done);
    const end = (): void => void (leaving.get(key) === done && leaving.delete(key));
    done.then(end, end);
    return done;
  };
  const endJobs = (machineId: Id, projectId: Id): void => {
    store.tx(w => {
      for (const { id } of w.openRemoteJobs({ machineId, direction: 'in', projectId })) w.endRemoteJob(machineId, id, 'cancelled', clock());
    });
    jobs.look();
  };
  const empty = (machineId: Id, projectId: Id, isStillShared = () => true): Promise<void> =>
    remove(machineId, projectId, () =>
      store.tx(w => {
        const copy = w.projectCopies(machineId).find(entry => entry.projectId === projectId);
        if (!copy) return;
        // Of a computer that is no longer linked, nobody would ever ask for it again.
        if (!isStillShared() || w.machine(machineId)?.revokedAt !== null) return w.deleteProjectCopy(machineId, projectId);
        w.deleteLentSessions({ machineId, projectId });
        w.saveProjectCopy({ ...copy, lastUsedAt: null });
      }),
    );
  const forget: Copies['forget'] = (machineId, projectId) => {
    endJobs(machineId, projectId);
    onForget(machineId, projectId);
    const key = keyOf(machineId, projectId);
    const before = shares.get(key);
    return empty(machineId, projectId, () => shares.get(key) !== before);
  };
  const quietly = (work: Promise<void>): Promise<void> => work.catch(error => log('warn', 'A copy of a project could not be deleted yet', describeError(error)));

  const deletesAt = ({ machineId, lastUsedAt }: ProjectCopyRecord): Ms => {
    const heard = isConnected(machineId) ? clock() : (store.read.machine(machineId)?.lastSeenAt ?? 0);
    return Math.max(lastUsedAt ?? 0, heard) + KEEP_PROJECT_COPY_MS;
  };

  return {
    placeOf,
    use: async (machineId, projectId, job) => {
      const key = keyOf(machineId, projectId);
      for (let gone = leaving.get(key); gone; gone = leaving.get(key)) await gone.catch(() => {});
      if (!copyOf(machineId, projectId)) throw new OrcError('stale', 'This project is not shared with this computer');
      // Nothing may come between this look and the entry below.
      const work = job();
      const all = users.get(key) ?? new Set();
      users.set(key, all.add(work));
      try {
        return await work;
      } finally {
        all.delete(work);
        if (all.size === 0) users.delete(key);
        sizes.delete(key);
      }
    },
    open: async (machineId, projectId, sample) => {
      const { root, repo } = placeOf(machineId, projectId);
      // Before anything is on the disk, or a crash would leave a folder that nobody lists.
      store.tx(w => w.saveProjectCopy({ ...need(copyOf(machineId, projectId), 'project'), lastUsedAt: clock() }));
      if (existsSync(repo)) return repo;
      // Two tasks of a project that is new here can begin at once.
      const made =
        making.get(repo) ??
        (async () => {
          await mkdir(root, { recursive: true });
          const unfinished = `${repo}.new`;
          await platform.removeDir(unfinished, root);
          await git.makeCopy(unfinished, sample);
          await rename(unfinished, repo);
        })().finally(() => making.delete(repo));
      making.set(repo, made);
      await made;
      return repo;
    },
    share: (machineId, projects) => {
      const before = store.read.projectCopies(machineId);
      const shared = new Set<Id>();
      store.tx(w => {
        for (const { projectId, name, mainEpoch, roles } of projects) {
          // What this computer decides about itself can't be somebody else's as well.
          const own = w.project(projectId);
          if (own && own.mainState !== 'elsewhere') continue;
          if (isGivenUp(w, machineId, projectId, mainEpoch)) continue;
          const known = before.find(copy => copy.projectId === projectId);
          shared.add(projectId);
          shares.set(keyOf(machineId, projectId), (shares.get(keyOf(machineId, projectId)) ?? 0) + 1);
          if (known && known.mainEpoch > mainEpoch) continue;
          w.saveProjectCopy({ machineId, projectId, name, mainEpoch, roles, lastUsedAt: known?.lastUsedAt ?? null });
        }
      });
      for (const { projectId } of before) if (!shared.has(projectId)) void quietly(forget(machineId, projectId));
    },
    forget,
    discard: async (machineId, projectId) => {
      need(copyOf(machineId, projectId), 'copy');
      if (isBusy(machineId, projectId)) throw new OrcError('busy', 'This computer is working on this project right now. Try again when it is done');
      await empty(machineId, projectId);
    },
    settle: async machineId => {
      for (const key of users.keys()) if (key.startsWith(`${machineId}/`)) await settled(key);
    },
    forgetAll: machineId =>
      store.tx(w => {
        for (const { projectId } of w.projectCopies(machineId)) w.deleteProjectCopy(machineId, projectId);
      }),
    list: () =>
      Promise.all(
        store.read.projectCopies().flatMap(copy => {
          const { machineId, projectId, name, lastUsedAt } = copy;
          if (lastUsedAt === null) return [];
          const key = keyOf(machineId, projectId);
          const size = sizes.get(key) ?? measureTree(placeOf(machineId, projectId).root, closing.signal).then(({ bytes }) => Math.round(bytes), () => 0);
          sizes.set(key, size);
          return [size.then(bytes => ({ machineId, projectId, name, bytes, lastUsedAt, deletesAt: deletesAt(copy) }))];
        }),
      ),
    sweep: async () => {
      for (const copy of store.read.projectCopies()) {
        const { machineId, projectId, lastUsedAt } = copy;
        if (lastUsedAt !== null && !isBusy(machineId, projectId) && deletesAt(copy) <= clock()) await quietly(empty(machineId, projectId));
      }
      for (const { id, revokedAt } of store.read.machines()) {
        // The whole folder of an unlinked one goes elsewhere.
        if (revokedAt !== null) continue;
        for (const name of await namesIn(path.join(folder, id))) {
          // Read again each time: a copy can arrive while this goes on.
          const isKnown = name === QUARANTINE || name.startsWith(COLLECTED) || name.startsWith(STAGING) || store.read.projectCopies(id).some(({ projectId }) => shortName(projectId) === name);
          if (!isKnown) await quietly(platform.removeDir(path.join(folder, id, name), folder));
        }
      }
    },
    stop: () => closing.abort(),
  };
};
