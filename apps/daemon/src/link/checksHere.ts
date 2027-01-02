import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { runGateChecked, type Gates } from '@orc/gates';
import { worktreeEnv, type Git } from '@orc/git';
import {
  CONFIG_FILE,
  LINK_MAX_BINARY_BYTES,
  LINK_MAX_LOG_BYTES,
  LINK_MAX_OPEN_JOBS,
  linkMessage,
  OrcError,
  type GateDef,
  type Id,
  type JobRefusal,
  type LinkMessage,
  type MachineLimits,
  type Ms,
  type ProjectConfig,
  type RemoteJobRecord,
  type Sha,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { readEnd } from '../merging/logs.ts';
import { createPreparation, snapshotOf } from '../merging/preparation.ts';
import { findMissingProgram } from '../merging/programs.ts';
import { redact } from '../redact.ts';
import { cutStart } from '../tasks/text.ts';
import { shortName, type Copies, type CopyPlace } from './copies.ts';
import type { Helping } from './helping.ts';
import type { JobRef, Jobs } from './jobs.ts';
import type { LentWorks } from './lentWorks.ts';
import { failureOf, jobFailure } from './problems.ts';
import type { Sessions } from './sessions.ts';
import type { TasksHere } from './tasksHere.ts';

/** Less than a message holds. */
const MAX_TAIL = 50_000;

/**
 * The jobs that this computer has accepted from others, and the checks among them. An agent's work itself is up to `tasksHere.ts`; that
 * a job begins, ends, and outlives a broken connection for a while is the same for both.
 */
export interface ChecksHere {
  /** The connection to this main is gone. Its work goes on for a while, and then it ends. */
  cut(machineId: Id): void;
  /** It is there, perhaps again: it hears what goes on here for it, and then what it has missed. */
  ready(machineId: Id): void;
  /** What a crash has left. Its programs have been ended by then. */
  start(): void;
  /** Ends all of it and tells whoever it was for. Nothing new is accepted until `takeAgain`. Resolves when none of its programs runs any more. */
  endAll(): Promise<void>;
  takeAgain(): void;
  /** Resolves when nothing is being deleted any more either. */
  settled(): Promise<void>;
}

export interface ChecksHereParts {
  core: Core;
  git: Git;
  gates: Pick<Gates, 'parseConfig' | 'run'>;
  sessions: Pick<Sessions, 'receive' | 'send' | 'state'>;
  jobs: Jobs;
  copies: Copies;
  helping: Helping;
  agents: Pick<TasksHere, 'accountFor' | 'idle' | 'isBusy' | 'go' | 'cut'>;
  /** For the page of this computer. */
  shown: Pick<LentWorks, 'accepted' | 'checks' | 'check' | 'ended'>;
  limits(): MachineLimits;
  /** How long a main may be away. By then it has given the work up as well. */
  graceMs: Ms;
  /** What runs here for this main has changed. */
  onChange(machineId: Id): void;
}

type Said = { name: 'check.gate'; body: Omit<LinkMessage<'check.gate'>, 't' | 'v' | 'jobId' | 'epoch' | 'seq'> } | { name: 'check.log'; body: { gate: string; bytes: number; isLast: boolean }; bytes: Buffer };

/** One that runs, or has just ended. */
interface Running {
  ref: JobRef;
  stop: AbortController;
  /** Whether the main listens. Not from the end of a connection until it has asked for the rest. */
  isHeard: boolean;
  /** What it may not know yet. */
  unsure: { said: Said; seq: number }[];
  /** The last word, which is said as often as the main asks. */
  end: Pick<LinkMessage<'check.done'>, 'failure'> | null;
  /** When none of its programs runs any more. */
  quiet: Promise<void>;
}

const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;

export const createChecksHere = ({ core, git, gates, sessions, jobs, copies, helping, agents, shown, limits, graceMs, onChange }: ChecksHereParts): ChecksHere => {
  const { store, clock, newId, log, platform } = core;
  const setUp = createPreparation({ platform, git });
  const running = new Map<string, Running>();
  const late = new Map<Id, NodeJS.Timeout>();
  /** With the folders that are deleted afterwards. */
  const works = new Set<Promise<void>>();
  /** A main that hears that its work is back gives it out again at once. */
  let isEnding = false;

  const jobsFor = (machineId?: Id): RemoteJobRecord[] => store.read.openRemoteJobs({ direction: 'in', ...(machineId !== undefined && { machineId }) });
  /** Whether everything of it was done before it ended. */
  const isDone = ({ machineId, id: jobId, kind }: RemoteJobRecord): boolean => (kind === 'check' ? running.get(keyOf({ machineId, jobId }))?.end != null : !agents.isBusy({ machineId, jobId }));
  const tell = (machineId: Id, message: LinkMessage): void => {
    try {
      sessions.send(machineId, message);
    } catch {
      // It isn't there. At the next connection it hears what there still is.
    }
  };
  const end = (ended: readonly RemoteJobRecord[]): void => {
    if (ended.length === 0) return;
    store.tx(w => ended.forEach(job => w.endRemoteJob(job.machineId, job.id, isDone(job) ? 'done' : 'cancelled', clock())));
    // That stops their programs.
    jobs.look();
  };

  // Accepting ---------------------------------------------------------------------

  /** What `refusalOf` can't know. Nothing here can be changed from another computer. */
  const whyNot = (machineId: Id, { projectId, mainEpoch, work, full }: LinkMessage<'job.offer'>): { why: JobRefusal } | { accountId: Id | null } => {
    const { read } = store;
    if (read.projectCopies(machineId).find(copy => copy.projectId === projectId)?.mainEpoch !== mainEpoch) return { why: 'project' };
    const all = read.openRemoteJobs({ direction: 'in' });
    if (all.filter(job => job.machineId === machineId).length >= LINK_MAX_OPEN_JOBS) return { why: 'busy' };
    if (all.length >= read.settings().machine.linkSlots) return { why: 'slots' };
    if (isEnding || limits().resourceBlock) return { why: 'busy' };
    if (work.kind === 'check') return { accountId: null };
    return agents.accountFor(machineId, work, full);
  };

  // The kind of work and the project were checked with the message.
  sessions.receive('job.offer', (machineId, offer) => {
    const { jobId, epoch, projectId, work, full, foreign, seq } = offer;
    // A number counts once. That of a job in the other direction is taken as well.
    if (store.read.remoteJob(machineId, jobId)) return tell(machineId, linkMessage('job.gone', { jobId, epoch }));
    const answer = whyNot(machineId, offer);
    if ('why' in answer) return tell(machineId, linkMessage('job.refused', { jobId, epoch, seq: 1, why: answer.why }));
    const ref = { machineId, jobId };
    store.tx(w => {
      const isCheck = work.kind === 'check';
      w.createRemoteJob({
        machineId, id: jobId, direction: 'in', projectId, taskId: isCheck ? null : work.taskId, kind: work.kind, epoch, createdAt: clock(),
        role: isCheck ? null : work.role, isFull: full, isForeign: foreign, accountId: answer.accountId,
      });
      w.updateRemoteJob(machineId, jobId, { state: 'running', lastSeq: seq });
    });
    shown.accepted(ref, work.kind === 'check' ? null : (work.title ?? null));
    jobs.onOver(ref, () => over(ref, epoch));
    jobs.say(ref, 'job.accepted', {});
    onChange(machineId);
  });

  /** For whatever reason: its main wants it no more, or this computer does not. */
  const over = (ref: JobRef, epoch: number): void => {
    const check = running.get(keyOf(ref));
    check?.stop.abort(new OrcError('stale', 'This work is no longer wanted'));
    shown.ended(ref, check?.end ?? null);
    onChange(ref.machineId);
    // Only then, because the main may begin it again itself as soon as it hears this.
    void Promise.all([check?.quiet, agents.idle(ref)]).then(() => tell(ref.machineId, linkMessage('job.gone', { jobId: ref.jobId, epoch })));
  };
  const endOne = (machineId: Id, { jobId }: { jobId: Id }): void => end(jobsFor(machineId).filter(({ id }) => id === jobId));
  sessions.receive('job.cancel', endOne);
  sessions.receive('check.stop', (machineId, message) => (store.read.remoteJob(machineId, message.jobId)?.kind === 'check' ? endOne(machineId, message) : 'forbidden'));
  jobs.onGone(({ machineId, jobId }) => endOne(machineId, { jobId }));

  // Running -----------------------------------------------------------------------

  const sayAll = (check: Running): void => {
    const { ref, unsure } = check;
    if (!check.isHeard) return;
    const known = jobs.ackedUpTo(ref);
    while (unsure[0] && unsure[0].seq > 0 && unsure[0].seq <= known) unsure.shift();
    try {
      for (const entry of unsure) {
        if (entry.seq > 0) continue;
        const { said } = entry;
        entry.seq = said.name === 'check.log' ? jobs.say(ref, said.name, said.body, said.bytes) : jobs.say(ref, said.name, said.body);
      }
      if (check.end) jobs.say(ref, 'check.done', check.end);
    } catch {
      // The connection broke, or the job is over. In the first case the main asks for the rest.
      check.isHeard = false;
    }
  };
  const say = (check: Running, said: Said): void => {
    if (said.name === 'check.gate') shown.check(check.ref, said.body.gate, said.body.status);
    check.unsure.push({ said, seq: 0 });
    sayAll(check);
  };
  const sayLog = (check: Running, gate: string, logPath: string): void => {
    const text = redact(readEnd(logPath, LINK_MAX_LOG_BYTES)?.text ?? '');
    // Leaving secrets out can make it longer.
    const all = Buffer.from(text).subarray(-LINK_MAX_LOG_BYTES);
    for (let at = 0; at < all.length; at += LINK_MAX_BINARY_BYTES) {
      const bytes = all.subarray(at, at + LINK_MAX_BINARY_BYTES);
      say(check, { name: 'check.log', body: { gate, bytes: bytes.length, isLast: at + bytes.length >= all.length }, bytes });
    }
  };

  interface Folder {
    place: CopyPlace;
    /** Short, and of this job alone. */
    name: string;
    made: string[];
  }
  /** A fresh checkout with the setup of the project. */
  const prepare = async ({ ref }: Running, projectId: Id, config: ProjectConfig, sha: Sha, { place, name, made }: Folder, signal: AbortSignal) => {
    const dir = path.join(place.checks, `${name}${made.length}`);
    await mkdir(place.checks, { recursive: true });
    made.push(dir);
    await git.addCheckWorktree(place.repo, dir, sha);
    signal.throwIfAborted();
    // The second folder is for the base branch, and by then the files are used up.
    if (made.length === 1) await helping.fill(ref, projectId, dir, signal);
    signal.throwIfAborted();
    return { dir, result: await setUp(config, { dir, gateRunId: newId(), logPath: path.join(place.logs, `${name}.log`), signal }) };
  };
  const needPrograms = async (line: string | null, dir: string): Promise<void> => {
    const program = line === null ? null : await findMissingProgram(platform, line, dir);
    if (program !== null) throw jobFailure('failed', `The program "${program}" was not found there. The project needs it for: ${line}`);
  };
  const endOf = (tail: string): string => (tail.trim() === '' ? 'It printed nothing.' : `The end of its output:\n${tail.trimEnd()}`);

  const checkAll = async (check: Running, projectId: Id, { sha, base, configHash, gates: names }: LinkMessage<'check.run'>, folder: Folder, signal: AbortSignal): Promise<void> => {
    const { repo, logs } = folder.place;
    const commits = helping.commitsOf(check.ref);
    if (commits?.base !== base || (commits.head ?? base) !== sha) throw jobFailure('commits', 'The commits for this check have not arrived');
    const config = gates.parseConfig(await git.readFileAt(repo, base, CONFIG_FILE));
    const wanted = names.flatMap((name): GateDef[] => config.gates.filter(gate => gate.name === name));
    if (config.hash !== configHash || wanted.length !== names.length) throw jobFailure('config', `${CONFIG_FILE} is not the same on both computers`);

    await mkdir(logs, { recursive: true });
    const { dir, result } = await prepare(check, projectId, config, sha, folder, signal);
    if (result.status !== 'passed') {
      signal.throwIfAborted();
      await needPrograms(config.setup, dir);
      // The work can be the reason, or the project itself, or this computer.
      const onBase = sha === base ? result : (await prepare(check, projectId, config, base, folder, signal)).result;
      signal.throwIfAborted();
      if (onBase.status === 'passed') throw jobFailure('setup', `The setup of the project failed. ${endOf(result.tail)}`);
      throw jobFailure('failed', `The project can't be prepared there, also without this work. ${endOf(onBase.tail)}`);
    }
    for (const [i, gate] of wanted.entries()) {
      signal.throwIfAborted();
      say(check, { name: 'check.gate', body: { gate: gate.name, status: 'running', exitCode: null, tail: '' } });
      const logPath = path.join(logs, `${folder.name}-${i}.log`);
      const { status, exitCode, tail } = await runGateChecked(gates, gate, { gateRunId: newId(), cwd: dir, env: { ...worktreeEnv }, logPath, signal }, snapshotOf(git, dir));
      signal.throwIfAborted();
      if (status !== 'passed') await needPrograms(gate.run, dir);
      sayLog(check, gate.name, logPath);
      say(check, { name: 'check.gate', body: { gate: gate.name, status, exitCode, tail: cutStart(redact(tail), MAX_TAIL) } });
      if (status === 'passed') continue;
      // In a folder that is no longer the commit, the others would say nothing about it.
      const now = await snapshotOf(git, dir)();
      if (now.head !== sha || now.dirty.length > 0) return;
    }
  };

  const clear = async (ref: JobRef, projectId: Id, { place, name, made }: Folder): Promise<void> => {
    const [first] = made;
    if (first !== undefined) await helping.empty(ref, projectId, first);
    for (const dir of made) {
      await platform.removeDir(dir, place.checks);
      await git.removeCheckWorktree(place.repo, dir);
    }
    for (const file of [`${name}.log`, ...Array.from({ length: 20 }, (_, i) => `${name}-${i}.log`)]) await platform.removeDir(path.join(place.logs, file), place.logs);
  };

  sessions.receive('check.run', (machineId, message) => {
    const { jobId } = message;
    const ref = { machineId, jobId };
    const key = keyOf(ref);
    const job = store.read.remoteJob(machineId, jobId);
    if (job?.kind !== 'check' || running.has(key)) return 'forbidden';
    const { projectId } = job;
    const quiet = Promise.withResolvers<void>();
    const check: Running = { ref, stop: new AbortController(), isHeard: true, unsure: [], end: null, quiet: quiet.promise };
    running.set(key, check);
    shown.checks(ref, message.gates);
    const { signal } = check.stop;
    const work = copies
      // The copy isn't deleted before this has ended, folders included.
      .use(machineId, projectId, async () => {
        const folder: Folder = { place: copies.placeOf(machineId, projectId), name: `c${shortName(jobId).slice(0, 10)}`, made: [] };
        try {
          await checkAll(check, projectId, message, folder, signal);
          check.end = { failure: null };
        } catch (error) {
          if (!signal.aborted) log('warn', 'A check for another computer could not run', describeError(error));
          check.end = { failure: failureOf(error, 'project') };
        } finally {
          quiet.resolve();
        }
        if (!signal.aborted) sayAll(check);
        await clear(ref, projectId, folder);
      })
      .catch(error => {
        log('warn', 'A check for another computer or the end of its folder failed', describeError(error));
        if (check.end) return;
        // It didn't even begin. Its main must not wait for it.
        check.end = { failure: failureOf(error, 'project') };
        sayAll(check);
      })
      .finally(() => {
        quiet.resolve();
        works.delete(work);
        // Until then it can be asked for again.
        jobs.onOver(ref, () => running.delete(key));
        jobs.look();
      });
    works.add(work);
  });

  // Coming and going --------------------------------------------------------------

  sessions.receive('job.go', (machineId, { jobId, epoch, from }) => {
    const job = store.read.remoteJob(machineId, jobId);
    if (job && job.kind !== 'check') return agents.go({ machineId, jobId }, from);
    const check = running.get(keyOf({ machineId, jobId }));
    if (!check) {
      // Between two steps of a transfer, which begins again by itself. Otherwise `check.run` was lost on the way.
      if (helping.commitsOf({ machineId, jobId })) endOne(machineId, { jobId });
      else if (!store.read.remoteJob(machineId, jobId)) tell(machineId, linkMessage('job.gone', { jobId, epoch }));
      return;
    }
    check.unsure = check.unsure.filter(({ seq }) => seq === 0 || seq >= from).map(({ said }) => ({ said, seq: 0 }));
    check.isHeard = true;
    sayAll(check);
  });

  const isWaitingFor = (machineId: Id): void => {
    if (late.has(machineId) || jobsFor(machineId).length === 0) return;
    const timer = setTimeout(() => {
      late.delete(machineId);
      end(jobsFor(machineId));
    }, graceMs);
    late.set(machineId, timer);
  };
  const isBack = (machineId: Id): void => {
    clearTimeout(late.get(machineId));
    late.delete(machineId);
  };

  return {
    cut: machineId => {
      agents.cut(machineId);
      for (const check of running.values()) if (check.ref.machineId === machineId) check.isHeard = false;
      isWaitingFor(machineId);
    },
    ready: machineId => {
      isBack(machineId);
      agents.cut(machineId);
      for (const check of running.values()) if (check.ref.machineId === machineId) check.isHeard = false;
      const open = store.read.openRemoteJobs({ machineId, direction: 'in' }).slice(0, LINK_MAX_OPEN_JOBS);
      tell(machineId, linkMessage('resume', { jobs: open.map(({ id, epoch, lastSeq }) => ({ jobId: id, epoch, acked: lastSeq })) }));
    },
    start: () => end(jobsFor()),
    takeAgain: () => void (isEnding = false),
    endAll: async () => {
      isEnding = true;
      const all = [...running.values()];
      const ended = jobsFor();
      end(ended);
      for (const machineId of [...late.keys()]) isBack(machineId);
      await Promise.all([...all.map(({ quiet }) => quiet), ...ended.map(({ machineId, id: jobId }) => agents.idle({ machineId, jobId }))]);
      // `over` tells their mains in a later step.
      await new Promise(resolve => setImmediate(resolve));
    },
    settled: async () => void (await Promise.allSettled(works)),
  };
};
