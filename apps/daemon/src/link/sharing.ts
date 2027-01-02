import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CONFIG_FILE,
  HELPER_GRACE_MS,
  LEAD_ROLE,
  LINK_MAX_PACK_BYTES,
  linkMessage,
  MAX_SHARED_NAME,
  MAX_SHARED_TITLE,
  OrcError,
  plainNameOf,
  type GatesPort,
  type Id,
  type LinkBody,
  type ProjectRecord,
  type RemoteJobRecord,
  type Sha,
  type TaskRecord,
} from '@orc/contracts';
import { taskBranch, taskRef, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, need, needMainProject, startsHere } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { namesIn } from '../machine/diskTree.ts';
import { chosenFor } from '../tasks/place.ts';
import { emitTask } from '../tasks/steps.ts';
import { COLLECTED, QUARANTINE, shortName } from './copies.ts';
import { needLinkGit } from './gitVersion.ts';
import type { JobRef, Jobs, Talk } from './jobs.ts';
import { createWindow, damaged, incomingPack, inPieces, nextAnswer, refusalIn, sendPack, type TransferLimits, type Turns } from './packs.ts';
import { readable, saidThere, type Cargo } from './problems.ts';
import type { Sessions } from './sessions.ts';

/** With the setup command of the project, whose own limit ends it before. */
const SETUP_EXTRA_MS = 10 * 60_000;
/** As many as a message holds. */
const MAX_PROJECTS = 200;
const MAX_ROLES = 100;


export interface Commits {
  base: Sha;
  /** Work on top of it. Null: none yet. */
  head: Sha | null;
}

/**
 * What the main does with its helpers, for a job that it has given to one of them. Everything throws `stale` once the job is
 * over, waits for HELPER_GRACE_MS when only the connection broke, and then begins again. Nothing counts before all of it has arrived.
 */
export interface Sharing {
  handlers: Pick<Handlers, 'setProjectMachines'>;
  /** Exactly these commits with their history, as far as the helper lacks them. */
  send(ref: JobRef, commits: Commits, signal?: AbortSignal): Promise<void>;
  /** The commits of a check, and the ignored files if the owner allows it. It begins with `check.run`. */
  sendCheck(ref: JobRef, commits: Commits, signal?: AbortSignal): Promise<void>;
  /** Sends a task, and has its folder made there: with its branch, the ignored files if the owner allows it, and the setup. */
  prepare(ref: JobRef, signal?: AbortSignal): Promise<void>;
  /**
   * Has the work stored there and brings it to the branch of the task here, and to nothing else. `problem`: what its
   * worker has to put right first, in the words of the helper.
   */
  collect(ref: JobRef, message: string, signal?: AbortSignal): Promise<{ headSha: Sha; problem: string | null }>;
  /** Tells a helper that has just connected what it may work for, and what it has to delete. */
  greet(machineId: Id): void;
  /** After a change: everybody hears what is new for them. */
  tell(): void;
  start(): Promise<void>;
}

export interface SharingParts {
  core: Core;
  git: Git;
  gates: Pick<GatesPort, 'parseConfig'>;
  sessions: Pick<Sessions, 'receive' | 'send' | 'state'>;
  jobs: Jobs;
  folder: string;
  limits: TransferLimits;
  sending: Turns;
  /** How long a helper may be away. */
  graceMs?: number;
}

/** Large files that Git keeps elsewhere are not in any commit, so the other computer would work with empty stand-ins and could not get the real ones. */
export const needNoLfs = async (git: Pick<Git, 'readFileAt'>, { rootPath }: ProjectRecord, sha: Sha): Promise<void> => {
  const attributes = await git.readFileAt(rootPath, sha, '.gitattributes');
  if (attributes === null || !/^[^#\n]*\sfilter=lfs\b/m.test(attributes)) return;
  throw new OrcError('rule_broken', 'This project keeps large files in Git LFS. Those are not sent to other computers, so it can only be worked on here', { reason: 'lfs' });
};

export const createSharing = ({ core, git, gates, sessions, jobs, folder, limits, sending, graceMs = HELPER_GRACE_MS }: SharingParts): Sharing => {
  const { store, clock, log, platform } = core;
  const { timing, keepFree } = limits;
  const disk = keepFree === undefined ? {} : { keepFree };
  /** What each one heard on this connection. */
  const told = new Map<Id, { projects: string; forgets: Set<string> }>();
  /** Files are collected in one folder for each helper and project. */
  let collecting: Promise<unknown> = Promise.resolve();

  const quarantineOf = (machineId: Id): string => path.join(folder, machineId, QUARANTINE);
  const refAt = async (repo: string, ref: string): Promise<Sha | null> => {
    try {
      return await git.head(repo, ref);
    } catch (error) {
      if (error instanceof OrcError && error.code === 'not_found') return null;
      throw error;
    }
  };

  // Who works for which project -------------------------------------------------

  const projectsFor = (machineId: Id): LinkBody<'projects'> => {
    const { read } = store;
    const projects = read.sharedProjects(machineId).flatMap(id => {
      const project = read.project(id);
      if (!project || project.archivedAt !== null || !['here', 'moving'].includes(project.mainState)) return [];
      const roles = read.roles(id).filter(({ name }) => name !== LEAD_ROLE).slice(0, MAX_ROLES).map(({ name, title }) => ({ name, title: plainNameOf(title, MAX_SHARED_TITLE, name) }));
      // Whatever the owner called it: the other side takes only plain names, and would refuse the whole list for one that isn't.
      return [{ projectId: id, name: plainNameOf(project.name, MAX_SHARED_NAME, 'Project'), mainEpoch: project.mainEpoch, roles }];
    });
    return { projects: projects.slice(0, MAX_PROJECTS) };
  };
  const tellOne = (machineId: Id): void => {
    if (sessions.state(machineId) !== 'connected') return;
    const last = told.get(machineId) ?? { projects: '', forgets: new Set<string>() };
    told.set(machineId, last);
    // First: one that is shared again after it was not must still be there afterwards.
    for (const { projectId, taskId, epoch, why, createdAt } of store.read.forgets(machineId)) {
      const key = JSON.stringify([projectId, taskId, epoch, createdAt]);
      if (last.forgets.has(key)) continue;
      last.forgets.add(key);
      if (taskId !== null) sessions.send(machineId, linkMessage('task.forget', { projectId, taskId, epoch }));
      else sessions.send(machineId, linkMessage('project.forget', { projectId, mainEpoch: epoch, why: why ?? 'unshared' }));
    }
    const body = projectsFor(machineId);
    const text = JSON.stringify(body);
    if (text === last.projects) return;
    last.projects = text;
    sessions.send(machineId, linkMessage('projects', body));
  };
  sessions.receive('project.forgotten', (machineId, { projectId, mainEpoch }) => store.tx(w => w.confirmForget({ machineId, projectId, taskId: null, epoch: mainEpoch })));
  sessions.receive('task.forgotten', (machineId, { projectId, taskId, epoch }) => store.tx(w => w.confirmForget({ machineId, projectId, taskId, epoch })));

  const needSendable = async (project: ProjectRecord, sha: Sha): Promise<void> => {
    await needLinkGit(core);
    await needNoLfs(git, project, sha);
  };

  // For one job -------------------------------------------------------------------

  const jobOf = ({ machineId, jobId }: JobRef): { job: RemoteJobRecord; project: ProjectRecord } => {
    const job = store.read.remoteJob(machineId, jobId);
    if (job?.direction !== 'out') throw new OrcError('not_found', 'This job does not exist');
    return { job, project: needMainProject(store.read, job.projectId) };
  };
  const taskOf = ({ taskId }: RemoteJobRecord): TaskRecord => need(taskId === null ? null : store.read.task(taskId), 'task');
  const inWords = async <T>(cargo: Cargo, work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      throw readable(error, cargo);
    }
  };

  const sendOnce = (ref: JobRef, { rootPath, baseBranch }: ProjectRecord, { base, head }: Commits, signal?: AbortSignal): Promise<void> =>
    jobs.during(ref, ['sync.have', 'sync.ready', 'sync.failed'], signal, async talk => {
      const { machineId } = ref;
      talk.say('sync.want', { baseBranch, base, head });
      const answer = await talk.next(timing.workMs);
      if (answer.message.t !== 'sync.have') throw refusalIn(answer);
      const { have } = answer.message;
      await sending.take(machineId, talk.signal, async () => {
        const pack = await git.packCommits(rootPath, { heads: head === null ? [base] : [base, head], have, maxBytes: LINK_MAX_PACK_BYTES, quarantine: quarantineOf(machineId), signal: talk.signal, ...disk });
        try {
          await sendPack(talk, pack, head ?? base, timing, false);
        } finally {
          await pack.remove();
        }
      });
      const end = await talk.next(timing.workMs);
      if (end.message.t !== 'sync.ready') throw refusalIn(end);
    });

  /** While the helper works on it, its branch moves here. A folder that is on it would keep the old files, and its next commit would undo the work. */
  const giveUpFolder = async ({ rootPath }: ProjectRecord, { id, worktree }: TaskRecord): Promise<void> => {
    if (worktree === null) return;
    const { removed, dirty } = await git.removeWorktree(rootPath, worktree);
    if (dirty) throw new OrcError('conflict', 'The folder of this task on this computer has work that is not committed yet');
    if (!removed) throw new OrcError('busy', 'Another program still uses the folder of this task on this computer. Close it, then try again');
    store.tx(w => {
      w.updateTask(id, { worktree: null }, clock());
      emitTask(w, id, clock());
    });
  };

  /** By way of a folder of their own: only so do the same rules count as for a folder on this computer. */
  const collectFiles = async ({ rootPath, copyFiles, id }: ProjectRecord, machineId: Id, sha: Sha): Promise<{ name: string; data: Buffer }[]> => {
    const dir = path.join(folder, machineId, `${COLLECTED}${shortName(id)}`);
    const clear = async (): Promise<void> => {
      if (!(await git.removeCheckWorktree(rootPath, dir))) throw new OrcError('busy', 'Another program still uses files that were collected for a helper');
    };
    await clear();
    try {
      await git.addCheckWorktree(rootPath, dir, sha);
      const { copied } = await git.copyIgnored(rootPath, dir, copyFiles);
      const found = [];
      for (const name of copied) found.push({ name, data: await readFile(path.join(dir, name)) });
      return found;
    } finally {
      await clear();
    }
  };
  /** The number of the last piece. */
  const sendFiles = async (talk: Talk, all: readonly { name: string; data: Buffer }[]): Promise<number> => {
    const window = createWindow(talk, timing.pieceMs);
    let last = 0;
    for (const { name, data } of all) {
      let sent = 0;
      for await (const piece of inPieces((async function* () {
        yield data;
      })())) {
        if (!(await window.room())) return last;
        sent += piece.length;
        last = talk.say('prepare.file', { path: name, bytes: piece.length, isLast: sent === data.length }, piece);
        window.sent(last);
      }
    }
    return last;
  };

  /** Nothing unless the owner allows it for this project and helper. */
  const filesFor = async (project: ProjectRecord, machineId: Id, sha: Sha): Promise<{ name: string; data: Buffer }[]> => {
    const isAllowed = store.read.projectHelpers(project.id).some(helper => helper.machineId === machineId && helper.sendIgnoredFiles);
    if (!isAllowed || project.copyFiles.length === 0) return [];
    const work = collecting.then(() => collectFiles(project, machineId, sha));
    collecting = work.catch(() => {});
    return work;
  };

  const sendCheckOnce = async (ref: JobRef, project: ProjectRecord, commits: Commits, signal?: AbortSignal): Promise<void> => {
    await sendOnce(ref, project, commits, signal);
    const files = await filesFor(project, ref.machineId, commits.head ?? commits.base);
    if (files.length === 0) return;
    await jobs.during(ref, ['prepare.failed'], signal, async talk => {
      const last = await sendFiles(talk, files);
      if (!talk.hasNews()) await talk.acked(last, timing.pieceMs);
      if (talk.hasNews()) throw refusalIn(await talk.next(timing.pieceMs));
    });
  };

  const prepareOnce = async (ref: JobRef, signal?: AbortSignal): Promise<void> => {
    const { job, project } = jobOf(ref);
    const { rootPath } = project;
    const task = taskOf(job);
    // A report has no branch here, and reads the latest state each time, as it does on this computer.
    const isReport = job.kind === 'report';
    const branch = isReport ? taskBranch(task.id, '') : task.branch;
    const base = isReport ? await git.head(rootPath, project.baseBranch) : task.baseSha;
    if (branch === null || base === null) throw new OrcError('conflict', 'This task has no branch yet');
    const head = await refAt(rootPath, taskRef(branch));
    await sendOnce(ref, project, { base, head }, signal);
    // As it is in the commit that the helper has too. The latest one of the base branch can say something else.
    const config = gates.parseConfig(await git.readFileAt(rootPath, base, CONFIG_FILE));
    const files = job.kind === 'change' ? await filesFor(project, ref.machineId, head ?? base) : [];
    await jobs.during(ref, ['prepare.done', 'prepare.failed'], signal, async talk => {
      await sendFiles(talk, files);
      if (!talk.hasNews()) talk.say('prepare', { base, branch, configHash: config.hash });
      const answer = await talk.next(config.setupTimeoutSec * 1000 + SETUP_EXTRA_MS);
      if (answer.message.t !== 'prepare.done') throw refusalIn(answer);
    });
  };

  const collectOnce = async (ref: JobRef, message: string, signal?: AbortSignal): Promise<{ headSha: Sha; problem: string | null }> => {
    const { job, project } = jobOf(ref);
    const { rootPath } = project;
    const { id: taskId, branch, baseSha } = taskOf(job);
    if (job.kind !== 'change' || branch === null || baseSha === null) throw new OrcError('conflict', 'This task has no work that could come back');
    // The name is that of this computer's own task. What the helper says has none.
    const taskBranchRef = taskRef(branch);
    const before = await refAt(rootPath, taskBranchRef);
    return jobs.during(ref, ['pack.begin', 'pack.chunk', 'pack.end', 'commit.done', 'commit.failed'], signal, async talk => {
      talk.say('commit', { message });
      const first = await nextAnswer(talk, timing.workMs);
      const answer = first.message;
      if (answer.t === 'commit.failed') {
        if (answer.problem !== 'commits') throw saidThere(answer);
        return { headSha: before ?? baseSha, problem: saidThere(answer).message };
      }
      if (answer.t === 'commit.done') {
        if (answer.head !== null && answer.head !== before) throw damaged('The helper named commits that it did not send');
        talk.ack(answer.seq);
        return { headSha: before ?? baseSha, problem: null };
      }
      if (answer.t !== 'pack.begin') throw refusalIn(first);
      const { head } = answer;
      /** Before its commits are here: a crash must not leave any that nobody knows the maker of. */
      const noteMaker = (): void => {
        if (head === before) return;
        store.tx(w => {
          w.addTaskMaker(taskId, ref.machineId, clock());
          emitTask(w, taskId, clock());
        });
      };
      await limits.receiving.take(ref.machineId, talk.signal, () =>
        git.receiveCommits(rootPath, {
          pack: incomingPack(talk, timing, noteMaker),
          refs: [{ ref: taskBranchRef, head, expected: before }],
          base: baseSha,
          quarantine: quarantineOf(ref.machineId),
          signal: talk.signal,
          ...disk,
        }),
      );
      const last = await talk.next(timing.pieceMs);
      if (last.message.t !== 'commit.done' || last.message.head !== head) throw refusalIn(last);
      talk.ack(last.message.seq);
      return { headSha: head, problem: null };
    });
  };

  return {
    handlers: {
      setProjectMachines: async ({ params: { id }, body: { helpers, helperGates } }) => {
        const project = needMainProject(store.read, id);
        const before = new Set(store.read.projectHelpers(id).map(({ machineId }) => machineId));
        if (helpers.some(({ machineId }) => !before.has(machineId))) {
          await needLinkGit(core);
          await needNoLfs(git, project, await git.head(project.rootPath, project.baseBranch));
        }
        const view = store.tx(w => {
          const at = clock();
          needMainProject(w, id);
          const kept = new Set(helpers.map(({ machineId }) => machineId));
          const waiting = chosenFor(w, id, machineId => !kept.has(machineId));
          w.setProjectHelpers(id, helpers, at);
          w.updateProject(id, { helperGates });
          for (const taskId of waiting) emitTask(w, taskId, at);
          for (const job of w.openRemoteJobs({ direction: 'out', projectId: id })) if (!kept.has(job.machineId)) w.endRemoteJob(job.machineId, job.id, 'cancelled', at);
          emitProject(w, id, at);
          return need(w.projectView(id), 'project');
        });
        jobs.look();
        return view;
      },
    },
    send: (ref, commits, signal) => {
      const { project } = jobOf(ref);
      return inWords('project', needSendable(project, commits.head ?? commits.base).then(() => jobs.lasting(ref, signal, graceMs, () => sendOnce(ref, project, commits, signal))));
    },
    sendCheck: (ref, commits, signal) => {
      const { project } = jobOf(ref);
      return inWords('project', needSendable(project, commits.head ?? commits.base).then(() => jobs.lasting(ref, signal, graceMs, () => sendCheckOnce(ref, project, commits, signal))));
    },
    prepare: (ref, signal) => {
      const begin = async (): Promise<void> => {
        const { job, project } = jobOf(ref);
        const task = taskOf(job);
        const base = task.baseSha ?? (await git.head(project.rootPath, project.baseBranch));
        await needSendable(project, base);
        await giveUpFolder(project, task);
        if (job.kind !== 'report' && (task.branch === null || task.baseSha === null)) {
          // Chosen here and stored before anything is sent, or a crash would leave work that nobody finds.
          store.tx(w => {
            w.updateTask(task.id, { branch: task.branch ?? taskBranch(task.id, task.title), baseSha: base }, clock());
            emitTask(w, task.id, clock());
          });
        }
        await jobs.lasting(ref, signal, graceMs, () => prepareOnce(ref, signal));
      };
      return inWords('project', begin());
    },
    collect: (ref, message, signal) => inWords('work', jobs.lasting(ref, signal, graceMs, () => collectOnce(ref, message, signal))),
    greet: machineId => {
      told.delete(machineId);
      tellOne(machineId);
    },
    tell: () => {
      for (const { id, revokedAt } of store.read.machines()) if (revokedAt === null) tellOne(id);
    },
    start: async () => {
      // A crash can have left ignored files that were on their way, also for a computer that no longer helps.
      const projects = new Map(store.read.projects().map(project => [`${COLLECTED}${shortName(project.id)}`, project]));
      for (const { id: machineId } of store.read.machines()) {
        const from = path.join(folder, machineId);
        for (const name of await namesIn(from)) {
          if (!name.startsWith(COLLECTED)) continue;
          const dir = path.join(from, name);
          const project = projects.get(name);
          try {
            if (project && startsHere(store.read, project.id)) await git.removeCheckWorktree(project.rootPath, dir).catch(() => false);
            // The files have to go, whatever Git says and whether or not the project is still there.
            await platform.removeDir(dir, folder);
          } catch (error) {
            log('warn', 'Files for a helper could not be deleted yet', describeError(error));
          }
        }
      }
    },
  };
};
