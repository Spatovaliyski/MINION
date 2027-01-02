import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_SLUG, CONFIG_FILE, LINK_MAX_RETURNED_PACK_BYTES, linkMessage, OrcError, type GatesPort, type Id, type LinkMessage, type RemoteJobRecord, type Sha } from '@orc/contracts';
import { PROJECT_LIMITS, receivedRef, taskRef, worktreeDir, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { namesIn } from '../machine/diskTree.ts';
import { commitFolder, createFolderSetup } from '../tasks/workspace.ts';
import { QUARANTINE, shortName, type Copies, type CopyPlace } from './copies.ts';
import { needLinkGit } from './gitVersion.ts';
import { LinkLost, type JobMessageName, type JobRef, type Jobs, type Talk } from './jobs.ts';
import { incomingPack, nextAnswer, refusalIn, sendPack, type TransferLimits, type Turns } from './packs.ts';
import { failureOf, jobFailure, type Cargo } from './problems.ts';
import type { Sessions } from './sessions.ts';
import type { Space } from './space.ts';

/** As many as a message holds. */
const MAX_HAVE = 2000;
/** As `copyIgnored` of Git's part, which checks them again. */
const MAX_FILE_BYTES = 20 * 1024 ** 2;
const MAX_FILES_BYTES = 100 * 1024 ** 2;
const MAX_FILES = 200;
/** What `taskBranch` makes. Anything else could be a branch of somebody else, or mean something to Git. */
const TASK_BRANCH = new RegExp(`^${APP_SLUG}/[\\p{L}\\p{N}_-][\\p{L}\\p{N}\\p{M}_-]{0,199}$`, 'u');
/** In the folder of the repository, where nobody works. It makes everything there ignored, as `copyIgnored` wants it, and nothing in the folders of tasks. */
const IGNORE_ALL = '.gitignore';

const FILES_NOTE = '.files.json';

const BASE = receivedRef('base');

/** What was sent for a job, and the folder that was made of it. */
interface Delivery {
  base: Sha;
  head: Sha | null;
  folder: { dir: string; branch: string } | null;
  /** The last work that the main has for certain. */
  known: Sha;
  /** Work on its way: counts as known once the message with this number was confirmed. */
  sent: { head: Sha; seq: number } | null;
  /** Bytes that its files may still take. */
  room: number;
}
/** Ignored files that came so far. */
interface Incoming {
  sizes: Map<string, number>;
  current: string | null;
  total: number;
  /** There was no room for the rest. The main knows, and what it had sent by then is dropped. */
  problem: unknown;
}

export interface Helping {
  /** The folder of a task for its agent, once it is prepared. Null before. */
  folderOf(ref: JobRef): string | null;
  /** The commits that have arrived for a job. Null: none yet. */
  commitsOf(ref: JobRef): Pick<Delivery, 'base' | 'head'> | null;
  /** Puts the ignored files that came for a job into its folder. Throws when there was no room for all of them. */
  fill(ref: JobRef, projectId: Id, dir: string, signal: AbortSignal): Promise<void>;
  /** Deletes those files again. */
  empty(ref: JobRef, projectId: Id, dir: string): Promise<void>;
  /** Deletes files that a crash left in folders. */
  start(): Promise<void>;
  /** Resolves when nothing runs any more. */
  settled(): Promise<void>;
}

export interface HelpingParts {
  core: Core;
  git: Git;
  gates: Pick<GatesPort, 'parseConfig'>;
  sessions: Pick<Sessions, 'receive' | 'send'>;
  jobs: Jobs;
  copies: Copies;
  space: Space;
  folder: string;
  limits: TransferLimits;
  sending: Turns;
  /** Ends the turn of a job that may still run. Its work is stored only once nothing writes any more. */
  idle(of: { machineId: Id; jobId?: Id; projectId?: Id; taskId?: Id }): Promise<void>;
  /** A task is over or went elsewhere, as far as the runs up to `epoch`. */
  onForget(of: { machineId: Id; projectId: Id; taskId: Id; epoch: number }): void;
}

/** What this computer does with the projects of a main it works for: takes commits, prepares folders, and returns what was made in them. */
export const createHelping = ({ core, git, gates, sessions, jobs, copies, space, folder, limits, sending, idle, onForget }: HelpingParts): Helping => {
  const { store, clock, log, platform } = core;
  const setup = createFolderSetup(platform);
  const running = new Map<string, { stop: AbortController; done: Promise<void> }>();
  const deliveries = new Map<string, Delivery>();
  const files = new Map<string, Incoming>();
  /** The last one that fills the top folder of a copy. */
  const filling = new Map<string, Promise<void>>();
  /** Folders of tasks that are being deleted. The same task can come back meanwhile. */
  const leaving = new Map<string, Promise<void>>();
  const { timing, keepFree } = limits;
  const disk = keepFree === undefined ? {} : { keepFree };

  const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;
  const quarantineOf = (machineId: Id): string => path.join(folder, machineId, QUARANTINE);
  const refAt = async (repo: string, ref: string): Promise<Sha | null> => {
    try {
      return await git.head(repo, ref);
    } catch (error) {
      if (error instanceof OrcError && error.code === 'not_found') return null;
      throw error;
    }
  };
  const incomingOf = (place: CopyPlace, jobId: Id): string => path.join(place.incoming, shortName(jobId));
  const filesNote = (place: CopyPlace, dir: string): string => path.join(place.notes, `${path.basename(dir)}${FILES_NOTE}`);

  /** One step of a job at a time. A new one takes the place of the one before: the main has begun again. */
  const run = (ref: JobRef, hears: readonly JobMessageName[], cargo: Cargo, failed: 'sync.failed' | 'prepare.failed' | 'commit.failed', step: (talk: Talk, job: RemoteJobRecord) => Promise<void>): void => {
    const key = keyOf(ref);
    const earlier = running.get(key);
    earlier?.stop.abort(new LinkLost());
    const stop = new AbortController();
    const done = (async () => {
      await earlier?.done;
      const job = store.read.remoteJob(ref.machineId, ref.jobId);
      if (!job) return;
      await copies.use(ref.machineId, job.projectId, () =>
        jobs.during(ref, hears, stop.signal, async talk => {
          try {
            await step(talk, job);
          } catch (error) {
            // Nobody waits for an answer then.
            if (!talk.signal.aborted) {
              log('warn', 'A step for another computer failed', { step: failed, ...describe(error) });
              talk.say(failed, failureOf(error, cargo));
            }
            throw error;
          }
        }),
      );
    })()
      .catch(() => {})
      .finally(() => void (running.get(key)?.done === done && running.delete(key)));
    running.set(key, { stop, done });
  };
  const describe = (error: unknown) => ({ error: describeError(error) });

  // Commits -------------------------------------------------------------------

  const take = async (talk: Talk, { machineId, id: jobId, projectId, taskId }: RemoteJobRecord, { base, head }: LinkMessage<'sync.want'>): Promise<void> => {
    const key = keyOf({ machineId, jobId });
    deliveries.delete(key);
    // Before the main packs anything for nothing.
    await needLinkGit(core);
    await space.left(machineId);
    const repo = await copies.open(machineId, projectId, base);
    talk.say('sync.have', { have: await git.receivedHeads(repo, MAX_HAVE) });
    const answer = await nextAnswer(talk, timing.workMs);
    if (answer.message.t !== 'pack.begin' || answer.message.head !== (head ?? base)) throw refusalIn(answer);
    const wanted = [{ ref: BASE, head: base }, ...(head === null ? [] : [{ ref: receivedRef(taskId === null ? 'check' : `task-${shortName(taskId)}`), head }])];
    const room = await limits.receiving.take(machineId, talk.signal, async () => {
      const left = await space.left(machineId);
      const pack = space.within(incomingPack(talk, timing), machineId, left);
      const refs = [];
      for (const { ref, head: sha } of wanted) refs.push({ ref, head: sha, expected: await refAt(repo, ref) });
      await git.receiveCommits(repo, { pack, refs, base: null, limits: PROJECT_LIMITS, quarantine: quarantineOf(machineId), signal: talk.signal, ...disk });
      return space.left(machineId).catch(() => 0);
    });
    deliveries.set(key, { base, head, folder: null, known: head ?? base, sent: null, room });
    talk.say('sync.ready', {});
  };

  // Folders ---------------------------------------------------------------------

  /** Ignored files can hold secrets of the project, so they are only there while a job needs them. */
  const clearFiles = async (place: CopyPlace, dir: string): Promise<void> => {
    const note = filesNote(place, dir);
    const names = await readFile(note, 'utf8').then(text => JSON.parse(text) as string[], () => []);
    // An agent can have put a link in the way. `removeDir` deletes nothing that lies outside.
    for (const name of names) await platform.removeDir(path.join(dir, name), dir).catch(error => log('warn', 'An ignored file was not where it was put', describe(error)));
    await platform.removeDir(note, place.notes);
  };
  const clearTop = async ({ repo }: CopyPlace): Promise<void> => {
    for (const name of await namesIn(repo)) if (name !== '.git') await platform.removeDir(path.join(repo, name), repo);
  };
  /** One after the other for each copy: all of its tasks use the same top folder on the way. */
  const putFiles = (place: CopyPlace, ref: JobRef, dir: string, signal: AbortSignal): Promise<void> => {
    const work = (filling.get(place.root) ?? Promise.resolve()).then(() => {
      signal.throwIfAborted();
      return fill(place, ref, dir);
    });
    const done = work.catch(() => {}).then(() => void (filling.get(place.root) === done && filling.delete(place.root)));
    filling.set(place.root, done);
    return work;
  };
  const fill = async (place: CopyPlace, ref: JobRef, dir: string): Promise<void> => {
    const from = incomingOf(place, ref.jobId);
    const names = [...(files.get(keyOf(ref))?.sizes.keys() ?? [])].filter(name => name.toLowerCase() !== IGNORE_ALL);
    try {
      if (names.length === 0) return;
      await clearTop(place);
      await writeFile(path.join(place.repo, IGNORE_ALL), '*\n');
      for (const name of names) {
        const target = path.join(place.repo, name);
        await mkdir(path.dirname(target), { recursive: true });
        await rename(path.join(from, name), target);
      }
      // Before they are there, or a crash would leave them.
      await mkdir(place.notes, { recursive: true });
      await writeFile(filesNote(place, dir), JSON.stringify(names));
      const { skipped } = await git.copyIgnored(place.repo, dir, names);
      if (skipped.length > 0) log('warn', 'Some ignored files were not put into the folder of a task', { files: skipped.length });
    } finally {
      await clearTop(place);
      if (existsSync(from)) await platform.removeDir(from, place.root);
    }
  };

  /** The branch of the task at `start`, with a folder. What is already there stays, unless the main has gone another way. */
  const openFolder = async ({ repo, worktrees }: CopyPlace, machineId: Id, dir: string, branch: string, start: Sha, signal: AbortSignal): Promise<void> => {
    const at = await refAt(repo, taskRef(branch));
    if (at !== null && at !== start) {
      const isThere = existsSync(dir);
      // Work that could not be sent yet, for example because the connection broke.
      const isAhead = isThere && (await git.isAncestor(repo, start, at));
      const isBehind = !isAhead && isThere && (await git.isAncestor(repo, at, start));
      if (!isAhead && !(isBehind && (await git.fastForward(repo, branch, at, start)).ok)) {
        await platform.removeDir(dir, worktrees);
        await git.removeWorktree(repo, dir);
        // A pack with nothing in it: the commits are here, and only the branch has to move, with the same checks as always.
        const pack = await git.packCommits(repo, { heads: [start], have: [start], maxBytes: 1024, quarantine: quarantineOf(machineId), signal, ...disk });
        try {
          await git.receiveCommits(repo, { pack: pack.read(), refs: [{ ref: taskRef(branch), head: start, expected: at }], base: null, quarantine: quarantineOf(machineId), signal, ...disk });
        } finally {
          await pack.remove();
        }
      }
    }
    signal.throwIfAborted();
    await mkdir(worktrees, { recursive: true });
    await git.addWorktree(repo, dir, branch, start);
  };

  const needRoom = (ref: JobRef): void => {
    const { problem } = files.get(keyOf(ref)) ?? {};
    if (problem) throw problem;
  };

  const prepare = async (talk: Talk, job: RemoteJobRecord, { base, branch, configHash }: LinkMessage<'prepare'>): Promise<void> => {
    const { machineId, projectId, taskId, kind, id: jobId } = job;
    const { signal } = talk;
    const delivery = deliveries.get(keyOf({ machineId, jobId }));
    if (taskId === null || !TASK_BRANCH.test(branch)) throw jobFailure('failed', 'This is no task that can have a folder');
    if (delivery?.base !== base) throw jobFailure('commits', 'The commits for this task have not arrived yet');
    needRoom({ machineId, jobId });
    const place = copies.placeOf(machineId, projectId);
    const config = gates.parseConfig(await git.readFileAt(place.repo, base, CONFIG_FILE));
    if (config.hash !== configHash) throw jobFailure('config', `${CONFIG_FILE} is not the same on both computers`);
    const dir = worktreeDir(place.worktrees, taskId);
    await leaving.get(dir);
    signal.throwIfAborted();
    await clearFiles(place, dir);
    await openFolder(place, machineId, dir, branch, delivery.head ?? base, signal);
    // A report only reads, so nothing of the project runs for it.
    if (kind === 'change') {
      await putFiles(place, { machineId, jobId }, dir, signal);
      signal.throwIfAborted();
      const notes = { config, readyFile: path.join(place.notes, `${path.basename(dir)}.json`), logPath: path.join(place.logs, `${path.basename(dir)}.log`), signal };
      if (!(await setup.isReady(dir, notes))) {
        try {
          await setup.run(dir, notes);
        } catch (error) {
          throw signal.aborted || !(error instanceof OrcError) ? error : jobFailure('setup', error.message);
        }
      }
    }
    delivery.folder = { dir, branch };
    talk.say('prepare.done', {});
  };

  const hearFile = (ref: JobRef, { path: name, bytes, isLast, seq }: LinkMessage<'prepare.file'>, data: Buffer | null): 'forbidden' | void => {
    const job = store.read.remoteJob(ref.machineId, ref.jobId);
    const key = keyOf(ref);
    const delivery = deliveries.get(key);
    if (!job || job.kind === 'report' || !data || !delivery || running.has(key)) return 'forbidden';
    const known = files.get(key) ?? { sizes: new Map<string, number>(), current: null, total: 0, problem: null };
    if (known.problem) return;
    const size = (known.sizes.get(name) ?? 0) + bytes;
    const isNext = known.current === null ? !known.sizes.has(name) : known.current === name;
    if (!isNext || size > MAX_FILE_BYTES || known.total + bytes > MAX_FILES_BYTES || known.sizes.size >= MAX_FILES + 1) return 'forbidden';
    try {
      space.take(ref.machineId, bytes, delivery.room);
    } catch (error) {
      files.set(key, { ...known, problem: error });
      log('warn', 'There is no room for the files of another computer', describe(error));
      jobs.say(ref, 'prepare.failed', failureOf(error, 'project'));
      return;
    }
    delivery.room -= bytes;
    const target = path.join(incomingOf(copies.placeOf(ref.machineId, job.projectId), ref.jobId), name);
    mkdirSync(path.dirname(target), { recursive: true });
    appendFileSync(target, data, { mode: 0o600, flag: known.current === null ? 'wx' : 'a' });
    known.sizes.set(name, size);
    known.total += bytes;
    known.current = isLast ? null : name;
    files.set(key, known);
    jobs.ack(ref, seq);
  };
  /** They come before `prepare` and `check.run`. Those of an attempt that broke off count for nothing. */
  const dropFiles = async (ref: JobRef, projectId: Id): Promise<void> => {
    files.delete(keyOf(ref));
    const place = copies.placeOf(ref.machineId, projectId);
    if (existsSync(place.root)) await platform.removeDir(incomingOf(place, ref.jobId), place.root);
  };

  // Work ------------------------------------------------------------------------

  const give = async (talk: Talk, { machineId, id: jobId, projectId, kind }: RemoteJobRecord, message: string): Promise<void> => {
    const ref = { machineId, jobId };
    const delivery = deliveries.get(keyOf(ref));
    if (kind !== 'change' || !delivery?.folder) throw jobFailure('failed', 'There is no folder with work of this task');
    const { dir, branch } = delivery.folder;
    await idle(ref);
    talk.signal.throwIfAborted();
    const problem = await commitFolder(git, dir, branch, message);
    if (problem !== null) throw jobFailure('commits', problem);
    const { repo } = copies.placeOf(machineId, projectId);
    const head = await git.head(repo, taskRef(branch));
    if (delivery.sent && jobs.ackedUpTo(ref) >= delivery.sent.seq) delivery.known = delivery.sent.head;
    if (head === delivery.known) return void talk.say('commit.done', { head: null });
    await sending.take(machineId, talk.signal, async () => {
      const pack = await git.packCommits(repo, { heads: [head], have: [delivery.base, delivery.known], maxBytes: LINK_MAX_RETURNED_PACK_BYTES, quarantine: quarantineOf(machineId), signal: talk.signal, ...disk });
      try {
        await sendPack(talk, pack, head, timing, true);
      } finally {
        await pack.remove();
      }
    });
    delivery.sent = { head, seq: talk.say('commit.done', { head }) };
  };

  // What the main asks for --------------------------------------------------------

  sessions.receive('sync.want', (machineId, message) => {
    const ref = { machineId, jobId: message.jobId };
    run(ref, ['pack.begin', 'pack.chunk', 'pack.end'], 'project', 'sync.failed', async (talk, job) => {
      jobs.onOver(ref, () => over(ref, job));
      await dropFiles(ref, job.projectId);
      await take(talk, job, message);
    });
  });
  sessions.receive('prepare.file', (machineId, message, bytes) => hearFile({ machineId, jobId: message.jobId }, message, bytes));
  sessions.receive('prepare', (machineId, message) => {
    const ref = { machineId, jobId: message.jobId };
    run(ref, [], 'project', 'prepare.failed', (talk, job) => prepare(talk, job, message));
  });
  sessions.receive('commit', (machineId, { jobId, message }) => run({ machineId, jobId }, [], 'work', 'commit.failed', (talk, job) => give(talk, job, message)));

  const endings = new Set<Promise<void>>();
  const inBackground = (work: Promise<void>, problem: string): void => {
    const done = work.catch(error => log('warn', problem, describe(error)));
    endings.add(done);
    void done.finally(() => endings.delete(done));
  };
  /** The job has ended: its folder stays for the next one of the same task, without the files of the owner. */
  const over = (ref: JobRef, { machineId, projectId }: RemoteJobRecord): void => {
    const key = keyOf(ref);
    const delivery = deliveries.get(key);
    deliveries.delete(key);
    const work = copies.use(machineId, projectId, async () => {
      await Promise.all([running.get(key)?.done, idle(ref)]);
      await dropFiles(ref, projectId);
      if (delivery?.folder) await clearFiles(copies.placeOf(machineId, projectId), delivery.folder.dir);
    });
    inBackground(work, 'Files for a job could not be deleted yet');
  };

  sessions.receive('projects', (machineId, { projects }) => copies.share(machineId, projects));
  sessions.receive('project.forget', (machineId, { projectId, mainEpoch }) => {
    const copy = store.read.projectCopies(machineId).find(entry => entry.projectId === projectId);
    if (copy && copy.mainEpoch > mainEpoch) return;
    // When this fails, the main asks again at the next connection.
    inBackground(
      copies.forget(machineId, projectId).then(() => sessions.send(machineId, linkMessage('project.forgotten', { projectId, mainEpoch }))),
      'A copy of a project could not be deleted yet',
    );
  });
  sessions.receive('task.forget', (machineId, { projectId, taskId, epoch }) => {
    store.tx(w => {
      for (const { id, epoch: of } of w.openRemoteJobs({ machineId, direction: 'in', taskId })) if (of <= epoch) w.endRemoteJob(machineId, id, 'cancelled', clock());
    });
    jobs.look();
    onForget({ machineId, projectId, taskId, epoch });
    const { repo, worktrees } = copies.placeOf(machineId, projectId);
    const dir = worktreeDir(worktrees, taskId);
    // Those of now. One that begins later waits for this, so this must not wait for it.
    const earlier = [...running].flatMap(([key, { done }]) => (key.startsWith(`${machineId}/`) ? [done] : []));
    const forget = async (): Promise<void> => {
      // In the queue of the copy, behind what the end of its jobs has just stopped.
      if (existsSync(repo)) {
        await Promise.all([...earlier, idle({ machineId, projectId, taskId })]);
        await platform.removeDir(dir, worktrees);
        await git.removeWorktree(repo, dir);
        space.forget(machineId);
      }
      store.tx(w => w.deleteLentSessions({ machineId, projectId, taskId }));
    };
    const isHere = store.read.projectCopies(machineId).some(copy => copy.projectId === projectId);
    const gone = isHere ? copies.use(machineId, projectId, forget) : Promise.resolve();
    const left = gone.catch(() => {}).then(() => void (leaving.get(dir) === left && leaving.delete(dir)));
    leaving.set(dir, left);
    inBackground(
      gone.then(() => sessions.send(machineId, linkMessage('task.forgotten', { projectId, taskId, epoch }))),
      'The folder of a task could not be deleted yet',
    );
  });

  return {
    folderOf: ref => deliveries.get(keyOf(ref))?.folder?.dir ?? null,
    commitsOf: ref => deliveries.get(keyOf(ref)) ?? null,
    fill: async (ref, projectId, dir, signal) => {
      needRoom(ref);
      await putFiles(copies.placeOf(ref.machineId, projectId), ref, dir, signal);
    },
    empty: ({ machineId }, projectId, dir) => clearFiles(copies.placeOf(machineId, projectId), dir),
    start: async () => {
      for (const { machineId, projectId } of store.read.projectCopies()) {
        const place = copies.placeOf(machineId, projectId);
        // The folders of checks are only there while one runs, so none is needed any more.
        const steps = [
          async () => {
            for (const name of await namesIn(place.notes)) if (name.endsWith(FILES_NOTE)) await clearFiles(place, path.join(place.worktrees, name.slice(0, -FILES_NOTE.length)));
          },
          () => clearTop(place),
          async () => {
            for (const name of await namesIn(place.checks)) {
              const dir = path.join(place.checks, name);
              await platform.removeDir(dir, place.checks);
              await git.removeCheckWorktree(place.repo, dir);
            }
          },
          async () => void (existsSync(place.root) && (await platform.removeDir(place.incoming, place.root))),
        ];
        // What one of them can't delete must not keep the rest from going.
        for (const step of steps) await step().catch(error => log('warn', 'Files for a job could not be deleted yet', describe(error)));
      }
    },
    settled: async () => void (await Promise.allSettled([...[...running.values()].map(({ done }) => done), ...endings])),
  };
};
