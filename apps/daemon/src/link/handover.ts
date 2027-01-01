import {
  canCancelHandover,
  HANDOVER_PROPOSAL_MS,
  linkMessage,
  MAX_SHARED_NAME,
  OrcError,
  plainNameOf,
  type HandoverProblem,
  type HandoverRecord,
  type HandoverView,
  type Id,
  type Ms,
  type Reader,
  type TaskRecord,
  type Writer,
} from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, need, needMainProject, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import type { ConfigReader } from '../projects/projectConfig.ts';
import { createArriving, type ArrivingParts } from './arriving.ts';
import { createDeparting, type Busy, type Steps } from './departing.ts';
import type { Jobs } from './jobs.ts';
import type { Releases } from './releases.ts';
import type { Sessions } from './sessions.ts';
import { needNoLfs } from './sharing.ts';
import type { HandoffsOf } from './stepDown.ts';

const TICK_MS: Ms = 1000;
/** Each event is stored, and the page needs no more. */
const PROGRESS_EVERY_MS: Ms = 2000;
/** From one computer. The owner gives away one project after the other. */
const MAX_PROPOSALS = 10;

export interface HandoverParts {
  core: Core;
  git: Git;
  readConfig: ConfigReader;
  sessions: Pick<Sessions, 'receive' | 'send' | 'state' | 'drained'>;
  jobs: Pick<Jobs, 'look'>;
  releases: Releases;
  busy: Busy;
  handoffs: HandoffsOf;
  review(w: Writer, task: TaskRecord, at: Ms): void;
  kick(): void;
  folder: string;
  graceMs: number;
  answerMs: number;
  keepFree?: number;
  appFolder?: ArrivingParts['appFolder'];
  home?: ArrivingParts['home'];
}

/**
 * Moves a project to another main. Both sides store each step, and everything up to `released` can be taken back: whatever breaks off,
 * the old main stays the main one. `released` is stored by the old main alone, in one transaction with giving the project up, and the new one
 * becomes it only with the signed word about that. So there can be a moment without a main, and never one with two.
 */
export interface Handover {
  handlers: Pick<Handlers, 'listHandovers' | 'proposeHandover' | 'acceptHandover' | 'cancelHandover' | 'reviewHandover' | 'confirmHandover'>;
  /** It has just connected. */
  ready(machineId: Id): void;
  /** The connection to it is gone. */
  cut(machineId: Id): void;
  /** The link has ended. Resolves when nothing of a handover with it is left here. */
  unlinked(machineId: Id): Promise<void>;
  /** Nothing may be unlinked from under a handover that only the other one can finish. */
  needNotReleased(machineId: Id): void;
  /** See `MainsParts`. */
  drop(w: Writer, projectId: Id, at: Ms): void;
  recovered(w: Writer, projectId: Id, at: Ms): void;
  settle(): void;
  /** Before anything of a project can start: a handover that a crash has broken off is over. */
  recover(): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

const isOpen = ({ state }: HandoverRecord): boolean => state !== 'done' && state !== 'cancelled';

export const createHandover = ({ core, git, readConfig, sessions, jobs, releases, busy, handoffs, review, kick, folder, graceMs, answerMs, keepFree, appFolder, home }: HandoverParts): Handover => {
  const { store, clock, newId, log } = core;
  const { read } = store;
  const moved = new Map<Id, { bytes: number; total: number; toldAt: number }>();
  /** Their work has to end, once what ended them is stored. */
  const over = new Set<Id>();
  let timer: NodeJS.Timeout | null = null;
  let unsubscribe = (): void => {};
  let isQueued = false;

  const viewOf = (from: Reader, handover: HandoverRecord): HandoverView => {
    const { id, projectId, projectName, direction, machineId, state, problem, confirmedAt, expiresAt, createdAt, updatedAt } = handover;
    const progress = state === 'copying' ? moved.get(id) : undefined;
    return {
      id,
      projectId,
      projectName,
      direction,
      machineId,
      state,
      problem,
      progress: progress ? { bytes: progress.bytes, total: progress.total } : null,
      waitsFor:
        direction === 'out' && state === 'draining'
          ? from.openRemoteJobs({ direction: 'out', projectId }).flatMap(job => (job.taskId === null ? [] : [{ taskId: job.taskId, title: from.task(job.taskId)?.title ?? '', machineId: job.machineId }]))
          : [],
      needsConfirmation: direction === 'in' && state === 'done' && confirmedAt === null && from.project(projectId)?.mainState === 'arrived',
      expiresAt: state === 'proposed' ? expiresAt : null,
      createdAt,
      updatedAt,
    };
  };
  const view = (id: Id): HandoverView => viewOf(read, need(read.handover(id), 'handover'));
  const emit: Steps['emit'] = (w, id) => void w.emit({ type: 'handover.updated', payload: { handover: viewOf(w, need(w.handover(id), 'handover')) }, projectId: null, at: clock() });

  const end = (w: Writer, { id, projectId, direction }: HandoverRecord, problem: HandoverProblem, at: Ms): void => {
    w.updateHandover(id, { state: 'cancelled', problem }, at);
    const project = w.project(projectId);
    if (direction === 'out' && project?.mainState === 'moving') {
      w.setProjectMain(projectId, { state: 'here', machineId: null, epoch: project.mainEpoch });
      if (project.archivedAt === null) emitProject(w, projectId, at);
    }
    emit(w, id);
    over.add(id);
  };
  /** What doesn't belong into a transaction. */
  const settle = (): void => {
    for (const id of over) {
      over.delete(id);
      moved.delete(id);
      const handover = read.handover(id);
      if (!handover || isOpen(handover)) continue;
      tell(handover, handover.problem ?? 'stopped');
      if (handover.direction === 'out') departing.stop(id);
      else arriving.drop(id);
    }
    kick();
  };
  const tell = ({ id, machineId }: HandoverRecord, problem: HandoverProblem): void => {
    if (sessions.state(machineId) === 'connected') sessions.send(machineId, linkMessage('handover.cancel', { handoverId: id, problem }));
  };
  const cancel = (id: Id, problem: HandoverProblem): void => {
    const handover = read.handover(id);
    if (!handover || !canCancelHandover(handover.state)) return;
    store.tx(w => end(w, handover, problem, clock()));
    settle();
  };
  const steps: Steps = {
    cancel,
    emit,
    progress: (id, bytes, total) => {
      const now = performance.now();
      const toldAt = moved.get(id)?.toldAt ?? -Infinity;
      const isNews = now - toldAt >= PROGRESS_EVERY_MS || bytes === total;
      moved.set(id, { bytes, total, toldAt: isNews ? now : toldAt });
      if (isNews) store.tx(w => emit(w, id));
    },
  };
  const departing = createDeparting({ core, git, sessions, jobs, releases, steps, busy, handoffs, folder, graceMs, answerMs, ...(keepFree !== undefined && { keepFree }) });
  const arriving = createArriving({ core, git, readConfig, sessions, steps, folder, ...(keepFree !== undefined && { keepFree }), ...(appFolder !== undefined && { appFolder }), ...(home !== undefined && { home }) });

  const openWith = (machineId: Id): HandoverRecord[] => read.handovers({ machineId, open: true });
  const isLate = ({ state, expiresAt }: HandoverRecord): boolean => state === 'proposed' && expiresAt !== null && expiresAt <= clock();
  const tick = (): void => {
    for (const handover of read.handovers({ open: true })) if (isLate(handover)) cancel(handover.id, 'expired');
    departing.look();
  };
  const lookSoon = (): void => {
    if (isQueued) return;
    isQueued = true;
    setImmediate(() => {
      isQueued = false;
      if (timer) departing.look();
    });
  };
  const needOpen = (id: Id): HandoverRecord => {
    const handover = need(read.handover(id), 'handover');
    if (isLate(handover)) {
      cancel(id, 'expired');
      throw new OrcError('expired', 'Nobody accepted this in time. Ask again on the other computer');
    }
    return handover;
  };

  // What the other one says --------------------------------------------------------------

  sessions.receive('handover.propose', (machineId, { handoverId, projectId, name, mainEpoch }) => {
    const project = read.project(projectId);
    const refuse = (): void => sessions.send(machineId, linkMessage('handover.cancel', { handoverId, problem: 'refused' }));
    if (read.handover(handoverId)) return 'forbidden';
    // What this computer decides about itself can't come from somebody else, and a copy to read only from the one that decides about it.
    const isOwn = project !== null && (project.mainState !== 'elsewhere' || project.mainMachineId !== machineId || project.mainEpoch > mainEpoch);
    const open = read.handovers({ open: true });
    if (isOwn || open.some(other => other.projectId === projectId) || open.filter(other => other.machineId === machineId).length >= MAX_PROPOSALS) return refuse();
    store.tx(w => {
      const at = clock();
      w.createHandover({ id: handoverId, projectId, projectName: name, direction: 'in', machineId, epoch: mainEpoch + 1, expiresAt: at + HANDOVER_PROPOSAL_MS, createdAt: at });
      emit(w, handoverId);
    });
  });
  sessions.receive('handover.accept', (machineId, { handoverId, have }) => {
    const handover = need(read.handover(handoverId), 'handover');
    if (handover.state !== 'proposed' || isLate(handover)) return tell(handover, handover.problem ?? 'expired');
    const project = read.project(handover.projectId);
    if (project?.mainState !== 'here' || project.archivedAt !== null) return cancel(handoverId, 'stopped');
    departing.accepted(handoverId, have);
  });
  sessions.receive('handover.cancel', (_, { handoverId, problem }) => {
    const handover = need(read.handover(handoverId), 'handover');
    if (handover.direction === 'in') {
      if (!canCancelHandover(handover.state)) return;
      store.tx(w => end(w, handover, problem, clock()));
      return settle();
    }
    // The new one may have all of it and only waits for the release. It gives nothing up before it hears that none comes.
    if (canCancelHandover(handover.state)) cancel(handoverId, problem);
    else if (handover.state === 'cancelled') tell(handover, handover.problem ?? problem);
  });
  sessions.receive('handover.begin', (_, message) => arriving.begin(message.handoverId, message));
  sessions.receive('handover.chunk', (_, message, bytes) => arriving.chunk(message.handoverId, message, bytes!));
  sessions.receive('handover.end', (_, { handoverId, digest }) => arriving.end(handoverId, digest));
  sessions.receive('handover.prepared', (_, { handoverId, digest }) => {
    const handover = need(read.handover(handoverId), 'handover');
    if (handover.state === 'cancelled') return tell(handover, handover.problem ?? 'stopped');
    departing.prepared(handoverId, digest);
  });
  sessions.receive('handover.release', (machineId, { release }) => {
    const handover = need(read.handover(release.handoverId), 'handover');
    const { id, projectId, epoch, digest, state } = handover;
    const proven = releases.toHere(machineId, release);
    if (!proven || release.projectId !== projectId || release.epoch !== epoch || release.digest !== digest) return 'forbidden';
    if (state === 'prepared') arriving.take(id, proven);
    if (state === 'prepared' || state === 'done') sessions.send(machineId, linkMessage('handover.done', { handoverId: id, epoch }));
  });
  sessions.receive('handover.done', (_, { handoverId, epoch }) => {
    const handover = need(read.handover(handoverId), 'handover');
    if (epoch !== handover.epoch || (handover.state !== 'released' && handover.state !== 'done')) return 'forbidden';
    if (handover.state === 'done') return;
    store.tx(w => {
      w.updateHandover(handoverId, { state: 'done' }, clock());
      emit(w, handoverId);
    });
  });

  // What the owner says ------------------------------------------------------------------

  const needConnected = (machineId: Id): void => {
    const machine = need(read.machine(machineId), 'computer');
    const state = machine.revokedAt === null ? sessions.state(machineId) : 'offline';
    if (state === 'version_mismatch') throw new OrcError('conflict', `"${machine.name}" runs another version of MINION. Update the older one first`);
    if (state !== 'connected') throw new OrcError('conflict', `"${machine.name}" is not connected right now`);
  };

  const handlers: Handover['handlers'] = {
    listHandovers: () => {
      const seen = new Set<Id>();
      const handovers = read.handovers().filter(handover => {
        const isLatest = !seen.has(handover.projectId);
        seen.add(handover.projectId);
        return isLatest || isOpen(handover);
      });
      return { handovers: handovers.map(handover => viewOf(read, handover)) };
    },
    proposeHandover: async ({ params: { id: projectId }, body: { machineId } }) => {
      const project = needMainProject(read, projectId);
      needConnected(machineId);
      await needNoLfs(git, project, await git.head(project.rootPath, project.baseBranch));
      const handoverId = newId();
      store.tx(w => {
        const at = clock();
        const { name, mainState, mainEpoch } = needMainProject(w, projectId);
        if (mainState !== 'here') throw new OrcError('conflict', 'This project is already moving to another computer');
        // Its commit may be on the base branch already, and only this computer could tell.
        if (w.tasks({ projectId, states: ['merging'] }).some(({ mergeRecorded }) => mergeRecorded)) throw new OrcError('conflict', 'A merge has not ended yet. Try again in a moment');
        w.createHandover({ id: handoverId, projectId, projectName: name, direction: 'out', machineId, epoch: mainEpoch + 1, expiresAt: at + HANDOVER_PROPOSAL_MS, createdAt: at });
        emit(w, handoverId);
        sessions.send(machineId, linkMessage('handover.propose', { handoverId, projectId, name: plainNameOf(name, MAX_SHARED_NAME, 'Project'), mainEpoch }));
      });
      return view(handoverId);
    },
    acceptHandover: async ({ params: { id }, body: { rootPath } }) => {
      const handover = needOpen(id);
      if (handover.direction !== 'in' || handover.state !== 'proposed') throw new OrcError('conflict', 'This can no longer be accepted');
      const { root, have } = await arriving.checkFolder(handover, rootPath);
      if (needOpen(id).state !== 'proposed') throw new OrcError('conflict', 'This can no longer be accepted');
      needConnected(handover.machineId);
      store.tx(w => {
        const at = clock();
        w.updateHandover(id, { state: 'accepted', rootPath: root }, at);
        w.updateHandover(id, { state: 'draining' }, at);
        emit(w, id);
        sessions.send(handover.machineId, linkMessage('handover.accept', { handoverId: id, have }));
      });
      return view(id);
    },
    cancelHandover: ({ params: { id } }) => {
      const handover = needOpen(id);
      const { direction, state, machineId } = handover;
      if (!canCancelHandover(state)) throw new OrcError('conflict', 'This can no longer be stopped');
      if (direction === 'in' && state === 'prepared') {
        // The old main may have given it up in this very moment. Only it can say, and its answer ends this one.
        needConnected(machineId);
        tell(handover, 'stopped');
      } else cancel(id, direction === 'in' && state === 'proposed' ? 'refused' : 'stopped');
      return view(id);
    },
    reviewHandover: async ({ params: { id } }) => {
      const { direction, state, review: kept, projectId } = need(read.handover(id), 'handover');
      if (direction !== 'in' || state !== 'done' || !kept) throw new OrcError('conflict', 'This project has not arrived here yet');
      const project = needProject(read, projectId);
      const { name, rootPath, rules } = project;
      const roles = read.roles(projectId).map(role => ({ name: role.name, title: role.title, instructions: role.instructions }));
      return { handoverId: id, projectId, name, rootPath, ...kept, rules, roles, config: (await readConfig(project)).config };
    },
    confirmHandover: ({ params: { id } }) => {
      const { direction, state, projectId } = need(read.handover(id), 'handover');
      if (direction !== 'in' || state !== 'done') throw new OrcError('conflict', 'This project has not arrived here yet');
      store.tx(w => {
        const at = clock();
        const { mainState, mainEpoch } = needProject(w, projectId);
        if (mainState !== 'arrived') throw new OrcError('conflict', 'There is nothing to confirm any more');
        w.setProjectMain(projectId, { state: 'here', machineId: null, epoch: mainEpoch });
        w.updateHandover(id, { confirmedAt: at }, at);
        // Requests and approvals of the old main didn't come along, so somebody has to be asked again.
        for (const task of w.tasks({ projectId, states: ['review'] })) review(w, task, at);
        emitProject(w, projectId, at);
        emit(w, id);
      });
      kick();
      return need(read.projectView(projectId), 'project');
    },
  };

  const drop: Handover['drop'] = (w, projectId, at) => {
    for (const handover of w.handovers({ projectId, open: true })) if (canCancelHandover(handover.state)) end(w, handover, 'stopped', at);
  };

  return {
    handlers,
    ready: machineId => {
      departing.repeat(machineId);
      // Whether it was given up meanwhile, or is off: it answers with one of the two.
      for (const { id, direction, state, digest } of openWith(machineId)) {
        if (direction === 'in' && state === 'prepared' && digest !== null) sessions.send(machineId, linkMessage('handover.prepared', { handoverId: id, digest }));
      }
    },
    cut: machineId => {
      for (const { id, direction, state } of openWith(machineId)) if (direction === 'out' || state !== 'prepared') cancel(id, 'disconnected');
    },
    unlinked: async machineId => {
      const ids = openWith(machineId).map(({ id }) => id);
      for (const id of ids) cancel(id, 'unlinked');
      await arriving.idle(ids);
    },
    needNotReleased: machineId => {
      const isReleased = openWith(machineId).some(({ direction, state }) => direction === 'out' && state === 'released');
      // Once it is gone for good, nothing else would let go of it. While it is there, the handover ends by itself in a moment.
      if (isReleased && sessions.state(machineId) !== 'offline') {
        throw new OrcError('conflict', 'A project is moving to this computer right now, and that can no longer be undone. Wait until it has arrived');
      }
    },
    drop,
    recovered: (w, projectId, at) => {
      for (const { id, state, direction } of w.handovers({ projectId, open: true })) {
        if (direction !== 'out' || state !== 'released') continue;
        w.updateHandover(id, { state: 'done' }, at);
        emit(w, id);
      }
    },
    settle,
    recover: () => {
      const broken = read.handovers({ open: true }).filter(({ direction, state }) => canCancelHandover(state) && (direction === 'out' || state !== 'prepared'));
      if (broken.length === 0) return;
      store.tx(w => broken.forEach(handover => end(w, handover, read.machine(handover.machineId)?.revokedAt === null ? 'stopped' : 'unlinked', clock())));
      log('info', 'A handover was broken off when the app ended. The project stays where it was', { handovers: broken.length });
      // Those that came here are cleared up by `start`.
      over.clear();
    },
    start: async () => {
      // One that was unlinked in the moment in which the app ended.
      for (const { id, machineId } of read.handovers({ open: true })) if (read.machine(machineId)?.revokedAt !== null) cancel(id, 'unlinked');
      await arriving.start();
      timer = setInterval(() => {
        try {
          tick();
        } catch (error) {
          log('error', 'Looking after handovers failed', describeError(error));
        }
      }, TICK_MS);
      timer.unref();
      unsubscribe = store.subscribe(events => {
        for (const { type, payload } of events) {
          if (type !== 'project.removed') continue;
          for (const { id } of read.handovers({ projectId: payload.projectId, open: true })) cancel(id, 'stopped');
        }
        if (events.some(({ type }) => !type.startsWith('turn.text'))) lookSoon();
      });
    },
    stop: async () => {
      unsubscribe();
      if (timer) clearInterval(timer);
      timer = null;
      await Promise.all([departing.settled(), arriving.settled()]);
    },
  };
};
