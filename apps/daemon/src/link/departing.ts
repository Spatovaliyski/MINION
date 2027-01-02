import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { HANDOVER_MAX_ROWS_BYTES, isTaskOver, LINK_MAX_PACK_BYTES, linkMessage, MAX_PICTURE_BYTES, OrcError, type HandoverProblem, type HandoverRecord, type HandoverRow, type Id, type ProjectRecord, type Reader, type RemoteJobRecord, type Sha, type Writer } from '@orc/contracts';
import { taskRef, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, need } from '../emit.ts';
import { describeError } from '../log.ts';
import { post } from '../tasks/post.ts';
import { QUARANTINE } from './copies.ts';
import type { Jobs } from './jobs.ts';
import { accountKeyOf } from './lending.ts';
import { inPieces } from './packs.ts';
import { bodyOf, type Releases } from './releases.ts';
import type { Sessions } from './sessions.ts';
import { createDigest, createFile, stagingOf, type Begin, type Part } from './staging.ts';
import { stepDown, type HandoffsOf } from './stepDown.ts';

/** What one side of a handover needs of what both share, see `handover.ts`. */
export interface Steps {
  /** Ends it, and everything stays with the old main. Nothing once that is no longer possible. */
  cancel(id: Id, problem: HandoverProblem): void;
  emit(w: Writer, id: Id): void;
  /** How much has gone over. */
  progress(id: Id, bytes: number, total: number): void;
}

/** What still runs in a project, and that only its own parts know. */
export interface Busy {
  /** Checks and merges. */
  merging(projectId: Id): boolean;
  pushing(projectId: Id): boolean;
}

export interface DepartingParts {
  core: Core;
  git: Pick<Git, 'packCommits' | 'head' | 'commitAll' | 'notIn'>;
  sessions: Pick<Sessions, 'send' | 'state' | 'drained'>;
  jobs: Pick<Jobs, 'look'>;
  releases: Releases;
  steps: Steps;
  busy: Busy;
  handoffs: HandoffsOf;
  /** For everything of other computers. */
  folder: string;
  graceMs: number;
  /** For the new main to look at all that came. */
  answerMs: number;
  keepFree?: number;
}

/** The side that gives a project away. Until `release` nothing has changed for it but that nothing new starts. */
export interface Departing {
  /** The new main has a folder for it. `have`: commits that are there already. */
  accepted(id: Id, have: readonly Sha[]): void;
  /** Goes on with each that waits for work to end. */
  look(): void;
  /** Work of a project that is still out on a helper. */
  waitsFor(read: Reader, projectId: Id): RemoteJobRecord[];
  /** The new main has all of it. The one step that counts. */
  prepared(id: Id, digest: string): void;
  /** Says again that the project was given up. */
  repeat(machineId: Id): void;
  /** Whatever still goes on for it. */
  stop(id: Id): void;
  settled(): Promise<void>;
}

const sizeOf = (file: string): number => {
  const info = statSync(file, { throwIfNoEntry: false });
  return info?.isFile() ? info.size : 0;
};
/** A row can't be told apart from the next one otherwise. JSON has no line break of its own. */
const LINE_END = Buffer.from('\n');

export const createDeparting = ({ core, git, sessions, jobs, releases, steps, busy, handoffs, folder, graceMs, answerMs, keepFree }: DepartingParts): Departing => {
  const { store, clock, newId, log, dataDir, platform } = core;
  const { read } = store;
  const going = new Map<Id, { have: readonly Sha[]; stop: AbortController; timer: NodeJS.Timeout | null; work: Promise<void> | null }>();

  const waitsFor: Departing['waitsFor'] = (from, projectId) => from.openRemoteJobs({ direction: 'out', projectId });
  const isAtWork = (projectId: Id): boolean =>
    busy.merging(projectId) ||
    busy.pushing(projectId) ||
    read.runningTurns({ projectId }).length > 0 ||
    // Its folder is being made, or its result stored.
    read.tasks({ projectId, states: ['running'] }).length > 0;

  const look = (): void => {
    for (const [id, one] of going) {
      const handover = read.handover(id);
      if (handover?.state !== 'draining' || one.work) continue;
      const { projectId } = handover;
      const out = waitsFor(read, projectId);
      if (isAtWork(projectId)) {
        if (one.timer) clearTimeout(one.timer);
        one.timer = null;
      } else if (out.length === 0) {
        if (one.timer) clearTimeout(one.timer);
        begin(handover, one);
      } else {
        // Only commits are on their way back now. What is not here by then is lost, and its task starts again.
        one.timer ??= setTimeout(() => {
          store.tx(w => {
            for (const { machineId, id: jobId } of waitsFor(w, projectId)) w.endRemoteJob(machineId, jobId, 'lost', clock());
          });
          jobs.look();
          look();
        }, graceMs);
      }
    }
  };

  const problemOf = (error: unknown): HandoverProblem => {
    const reason = error instanceof OrcError ? (error.details as { reason?: unknown } | undefined)?.reason : undefined;
    if (reason === 'disk') return 'disk';
    return typeof reason === 'string' ? 'data' : 'failed';
  };
  const begin = ({ id, projectId }: HandoverRecord, one: { stop: AbortController; have: readonly Sha[]; work: Promise<void> | null }): void => {
    store.tx(w => {
      w.updateHandover(id, { state: 'copying' }, clock());
      steps.emit(w, id);
    });
    one.work = send(need(read.handover(id), 'handover'), need(read.project(projectId), 'project'), one.have, one.stop.signal)
      .catch((error: unknown) => {
        if (one.stop.signal.aborted) return;
        log('warn', 'A project could not be handed over', { projectId, ...describeError(error) });
        steps.cancel(id, problemOf(error));
      })
      .finally(() => (one.work = null));
  };

  /** What an agent has not committed yet would stay behind otherwise. A result that waits for its review has its commit. */
  const commitWork = async (project: ProjectRecord): Promise<void> => {
    for (const { state, worktree, branch } of read.tasks({ projectId: project.id })) {
      if (isTaskOver(state) || ['verifying', 'review', 'merging'].includes(state) || worktree === null || branch === null || !existsSync(worktree)) continue;
      await git.commitAll(worktree, 'Unfinished work, before the project moved to another computer', branch);
    }
  };
  const headOf = async (root: string, branch: string): Promise<Sha | null> => {
    try {
      return await git.head(root, taskRef(branch));
    } catch (error) {
      if (error instanceof OrcError && error.code === 'not_found') return null;
      throw error;
    }
  };

  const send = async ({ id, projectId, machineId }: HandoverRecord, project: ProjectRecord, have: readonly Sha[], signal: AbortSignal): Promise<void> => {
    const { rootPath, baseBranch } = project;
    const staging = stagingOf(folder, machineId, id);
    try {
      await commitWork(project);
      const tasks = read.tasks({ projectId });
      const heads = new Map<Id, Sha>();
      for (const { id: taskId, branch } of tasks) {
        const sha = branch === null ? null : await headOf(rootPath, branch);
        if (sha !== null) heads.set(taskId, sha);
      }
      const base = await git.head(rootPath, baseBranch);
      const tips = [base, ...heads.values()];
      signal.throwIfAborted();
      const pack = await git.packCommits(rootPath, { heads: tips, have, maxBytes: LINK_MAX_PACK_BYTES, quarantine: path.join(folder, machineId, QUARANTINE), signal, ...(keepFree !== undefined && { keepFree }) });
      try {
        const gone = await git.notIn(rootPath, tips, tasks.flatMap(({ baseSha, headSha }) => [baseSha, headSha].filter(sha => sha !== null)));
        staging.make();
        const ahead = await git.notIn(rootPath, [base], [...heads.values()]);
        const files = writeRows(staging.rows, machineId, project, heads, { gone, ahead });
        signal.throwIfAborted();
        const total = pack.bytes + sizeOf(staging.rows) + files.reduce((sum, { size }) => sum + size, 0);
        const begun: Begin = { baseBranch, base, bytes: total, heads: [...heads].map(([taskId, sha]) => ({ taskId, sha })) };
        const digest = createDigest(begun);
        sessions.send(machineId, linkMessage('handover.begin', { handoverId: id, ...begun }));
        let seq = 0;
        let sent = 0;
        const pass = async (part: Part, size: number, source: AsyncIterable<Uint8Array>): Promise<void> => {
          let bytes = 0;
          for await (const piece of inPieces(source)) {
            signal.throwIfAborted();
            bytes += piece.length;
            const isLast = bytes === size;
            if (bytes > size) break;
            digest.add(part, piece, isLast);
            sessions.send(machineId, linkMessage('handover.chunk', { handoverId: id, seq: ++seq, part, bytes: piece.length, isLast }), piece);
            sent += piece.length;
            steps.progress(id, sent, total);
            await sessions.drained(machineId);
          }
          if (bytes !== size) throw new OrcError('conflict', 'A file changed while it was sent');
        };
        await pass({ kind: 'commits' }, pack.bytes, pack.read());
        await pass({ kind: 'rows' }, sizeOf(staging.rows), createReadStream(staging.rows));
        for (const { part, file, size } of files) await pass(part, size, createReadStream(file, { end: size - 1 }));
        signal.throwIfAborted();
        const whole = digest.end();
        // Before it is asked: the answer has to name the same.
        store.tx(w => w.updateHandover(id, { digest: whole }, clock()));
        sessions.send(machineId, linkMessage('handover.end', { handoverId: id, digest: whole }));
      } finally {
        await pack.remove();
      }
    } finally {
      await platform.removeDir(staging.root, folder).catch(error => log('warn', 'What was sent to another computer could not be deleted yet', describeError(error)));
    }
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => reject(new OrcError('unavailable', 'The other computer did not say in time whether all of it came')), answerMs);
      signal.addEventListener('abort', () => {
        clearTimeout(late);
        resolve();
      });
      if (signal.aborted) resolve();
    });
  };

  /** Everything as it is at this moment. Returns the files that belong to it. */
  const writeRows = (to: string, newMain: Id, project: ProjectRecord, heads: ReadonlyMap<Id, Sha>, { gone, ahead }: { gone: ReadonlySet<Sha>; ahead: ReadonlySet<Sha> }): { part: Part; file: string; size: number }[] => {
    const files: { part: Part; file: string; size: number }[] = [];
    const pictureOf = (id: Id): string => path.join(dataDir, 'pictures', id);
    /** A commit that nobody has any more would be refused, and says nothing anyway. */
    const tidy = (row: HandoverRow): HandoverRow => {
      if (row.row !== 'task') return row;
      const isLost = !isTaskOver(row.state) && !heads.has(row.id);
      const baseSha = isLost || row.baseSha === null || gone.has(row.baseSha) ? null : row.baseSha;
      const branch = isLost ? null : row.branch;
      // Of work that goes on, the owner there looks at all that its branch has, also at what was only committed for the move.
      const tip = isTaskOver(row.state) ? undefined : heads.get(row.id);
      const headSha = tip !== undefined && (row.headSha !== null || ahead.has(tip)) ? tip : row.headSha;
      return { ...row, branch, baseSha, headSha: baseSha === null || branch === null || headSha === null || gone.has(headSha) ? null : headSha };
    };
    const at = clock();
    const out = createFile(to);
    let bytes = 0;
    try {
      let held: Buffer[] = [];
      let size = 0;
      const flush = (): void => {
        if (size > 0) out.write(Buffer.concat(held));
        held = [];
        size = 0;
      };
      read.departing(
        project.id,
        {
          to: newMain,
          at,
          handoffs: handoffs(read, project.id, at),
          accountKeyOf,
          hasPicture: id => {
            const bytesThere = sizeOf(pictureOf(id));
            const known = (read.picture(id) ?? read.seenPicture(id))?.bytes;
            return bytesThere > 0 && bytesThere <= MAX_PICTURE_BYTES && bytesThere === known;
          },
          hasLog: file => sizeOf(file) > 0,
        },
        row => {
          if (row.row === 'picture') files.push({ part: { kind: 'picture', pictureId: row.id }, file: pictureOf(row.id), size: row.bytes });
          if (row.row === 'gate_run' && row.hasLog) {
            const { logPath } = need(read.gateRun(row.id), 'gate run');
            files.push({ part: { kind: 'log', gateRunId: row.id }, file: logPath, size: sizeOf(logPath) });
          }
          const line = Buffer.from(JSON.stringify(tidy(row)));
          held.push(line, LINE_END);
          size += line.length + 1;
          bytes += line.length + 1;
          if (bytes > HANDOVER_MAX_ROWS_BYTES) throw new OrcError('rule_broken', 'The board and the chats of this project are too large to move', { reason: 'too_large' });
          if (size > 1024 ** 2) flush();
        },
      );
      flush();
      out.finish();
    } finally {
      out.close();
    }
    // One kind after the other, as the new main takes them.
    return [...files.filter(({ part }) => part.kind === 'picture'), ...files.filter(({ part }) => part.kind === 'log')];
  };

  const sayReleased = ({ id, projectId, machineId, epoch }: HandoverRecord): void => {
    const release = read.releases(projectId).find(({ handoverId }) => handoverId === id);
    const project = read.project(projectId);
    // The owner may have taken it back since, or the new main passed it on.
    if (!release || project?.mainState !== 'elsewhere' || project.mainMachineId !== machineId || project.mainEpoch !== epoch) return;
    if (sessions.state(machineId) === 'connected') sessions.send(machineId, linkMessage('handover.release', { release: bodyOf(release) }));
  };

  return {
    accepted: (id, have) => {
      store.tx(w => {
        const at = clock();
        const { projectId, machineId } = need(w.handover(id), 'handover');
        const project = need(w.project(projectId), 'project');
        w.updateHandover(id, { state: 'accepted' }, at);
        w.updateHandover(id, { state: 'draining' }, at);
        w.setProjectMain(projectId, { state: 'moving', machineId, epoch: project.mainEpoch });
        steps.emit(w, id);
        emitProject(w, projectId, at);
      });
      going.set(id, { have, stop: new AbortController(), timer: null, work: null });
      look();
    },
    look,
    waitsFor,
    prepared: (id, digest) => {
      const handover = need(read.handover(id), 'handover');
      if (handover.state !== 'copying') return sayReleased(handover);
      if (handover.digest !== digest) return steps.cancel(id, 'data');
      const { projectId, machineId, epoch } = handover;
      const machine = need(read.machine(machineId), 'computer');
      const release = releases.sign({ handoverId: id, projectId, epoch, digest }, machine.pin);
      const helpers = read.projectHelpers(projectId).filter(helper => helper.machineId !== machineId);
      store.tx(w => {
        const at = clock();
        w.updateHandover(id, { state: 'prepared' }, at);
        w.updateHandover(id, { state: 'released' }, at);
        w.saveRelease(release);
        // In the chat of this copy alone: the new main learns of no computer that it isn't linked with.
        if (helpers.length > 0) {
          const names = helpers.map(helper => `"${w.machine(helper.machineId)?.name ?? 'Another computer'}"`).join(', ');
          const body = `This project moved to "${machine.name}". These computers helped with it here: ${names}. Links do not move. For each of them to help again, link it with "${machine.name}", let it lend to "${machine.name}", and choose it in the settings of the project there.`;
          const sessionId = (w.openLeadSession(projectId) ?? w.lastLeadSession(projectId))?.id;
          post(w, newId, { key: `handed-over:${id}`, projectId, taskId: null, ...(sessionId !== undefined && { sessionId }), sender: 'system', recipient: 'owner', body, badge: 'update', wakes: false }, at);
        }
        stepDown(w, projectId, { machineId, epoch }, handoffs, at);
        steps.emit(w, id);
      });
      log('info', 'Gave a project to another computer', { projectId, machineId, epoch });
      const one = going.get(id);
      going.delete(id);
      one?.stop.abort();
      jobs.look();
      sayReleased(need(read.handover(id), 'handover'));
    },
    repeat: machineId => {
      for (const handover of read.handovers({ machineId, open: true })) if (handover.direction === 'out' && handover.state === 'released') sayReleased(handover);
    },
    stop: id => {
      const one = going.get(id);
      if (!one) return;
      if (one.timer) clearTimeout(one.timer);
      one.stop.abort();
      if (one.work) void one.work.finally(() => going.delete(id));
      else going.delete(id);
    },
    settled: async () => void (await Promise.all([...going.values()].map(({ work }) => work))),
  };
};
