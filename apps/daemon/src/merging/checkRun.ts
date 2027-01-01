import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { gateEvidence, gatesOf } from '@orc/core';
import { createSetup, runGateChecked, type GateResult, type Gates } from '@orc/gates';
import { worktreeEnv, type Git } from '@orc/git';
import { OrcError, type GateDef, type GatePhase, type GateRunRecord, type GateStatus, type Id, type Ms, type ProjectConfig, type ProjectRecord, type Sha, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { redact } from '../redact.ts';
import { cutStart } from '../tasks/text.ts';
import { createExclusive } from './exclusive.ts';
import type { Folders } from './folders.ts';
import { logFolder, logPathOf } from './logs.ts';
import { findMissingProgram } from './programs.ts';
import type { Slots } from './slots.ts';

/**
 * What comes before the gates is stored as a run as well: it can take as long as they do, needs a slot
 * and has a log. No gate can have this name, because theirs contain no spaces.
 */
const PREPARATION = 'checkout and setup';
const MAX_REASON = 3000;
/** Another Git command in the same repository is over after a moment. */
const BUSY_RETRIES_MS: readonly Ms[] = [1_000, 4_000, 15_000];

export interface FailedGate {
  gate: string;
  status: Exclude<GateStatus, 'running' | 'passed'>;
  exitCode: number | null;
  tail: string;
  /** It doesn't run before the review, so this was the first time. */
  isLate: boolean;
}

export type Verdict =
  | { kind: 'passed' }
  /** `skipped`: gates that were not run after a failure, because they could not have said anything. */
  | { kind: 'failed'; failed: FailedGate[]; skipped: string[] }
  /** No worker can do anything about it. */
  | { kind: 'unavailable'; reason: string }
  /** Somebody stopped it. It proves nothing and is repeated when the task goes on. */
  | { kind: 'aborted' };

export interface CheckInput {
  project: ProjectRecord;
  taskId: Id;
  priority: number;
  phase: GatePhase;
  /** The commit to check. */
  sha: Sha;
  /** The commit of the base branch that `config` comes from. */
  base: Sha;
  /** With all gates. The phase decides which of them run. */
  config: ProjectConfig;
}

export type CheckCommit = (input: CheckInput, signal: AbortSignal) => Promise<Verdict>;

export const isBusy = (error: unknown): boolean => error instanceof OrcError && error.code === 'busy';

/** Repeats what failed only because another program was in the way. */
export const patiently = async <T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> => {
  for (const wait of BUSY_RETRIES_MS) {
    try {
      return await job();
    } catch (error) {
      if (!isBusy(error)) throw error;
      await sleep(wait, undefined, { signal });
    }
  }
  return job();
};

const failedGate = (gate: string, { status, exitCode, tail }: GateResult, isLate = false): FailedGate => ({ gate, status: status as FailedGate['status'], exitCode, tail: redact(tail), isLate });

const end = (tail: string): string => (tail.trim() === '' ? 'It printed nothing.' : `The end of its output:\n${cutStart(redact(tail.trimEnd()), MAX_REASON)}`);

/**
 * Runs the project's gates on one commit, in a checkout made for this alone. In the folder of the
 * worker, a change to an ignored file such as node_modules could make every gate pass, unseen by Git.
 */
export const createCheckRun = (parts: { core: Core; git: Git; gates: Gates; folders: Folders; slots: Slots }): CheckCommit => {
  const { core, git, gates, folders, slots } = parts;
  const { store, platform, clock, newId, dataDir } = core;
  const setup = createSetup({ platform });
  const exclusive = createExclusive();

  /** The runs of one check. One ends in the transaction in which the next begins, so its slot is never free in between. */
  const createRuns = ({ taskId, phase, config }: CheckInput) => {
    let open: Id | null = null;
    const finish = (w: Writer, { status, exitCode }: Pick<GateResult, 'status' | 'exitCode'>): void => {
      if (open === null) return;
      closeRun(w, open, { status, exitCode }, clock());
      open = null;
    };
    return {
      next: (gate: string, sha: Sha, before: GateResult | null): Pick<GateRunRecord, 'id' | 'logPath'> =>
        store.tx(w => {
          if (before) finish(w, before);
          const id = newId();
          const logPath = logPathOf(dataDir, id);
          // The newest run of a gate counts, and that must stay true when the clock is set back.
          const startedAt = w.gateRuns({ taskId, sha }).reduce((latest, run) => Math.max(latest, run.startedAt), clock());
          w.startGateRun({ id, taskId, phase, gate, sha, configHash: config.hash, startedAt, logPath });
          open = id;
          emitRun(w, id, 'gate.started');
          return { id, logPath };
        }),
      /** Whatever has no result by now was not finished. */
      end: (result: Pick<GateResult, 'status' | 'exitCode'> = { status: 'aborted', exitCode: null }): void => {
        if (open !== null) store.tx(w => finish(w, result));
      },
    };
  };

  const snapshotOf = (dir: string) => async () => ({ head: await git.head(dir), dirty: (await git.status(dir)).dirty });

  /** Makes the folder and runs the project's setup in it. The folder must be exactly the commit afterwards. */
  const prepare = async ({ project, config }: CheckInput, sha: Sha, run: { id: Id; logPath: string }, dirs: string[], signal: AbortSignal): Promise<{ dir: string; result: GateResult }> => {
    const dir = await patiently(signal, () => folders.make(project.rootPath, sha));
    dirs.push(dir);
    const { skipped } = project.copyFiles.length > 0 ? await git.copyIgnored(project.rootPath, dir, project.copyFiles) : { skipped: [] };
    signal.throwIfAborted();
    const runSetup = async (): Promise<GateResult> => {
      const result = await setup(config, { cwd: dir, env: { ...worktreeEnv }, logPath: run.logPath, signal });
      if (result) return result;
      writeFileSync(run.logPath, '[This project has no setup command]\n');
      return { status: 'passed', exitCode: 0, tail: '' };
    };
    const gate: GateDef = { name: PREPARATION, run: config.setup ?? '', timeoutSec: config.setupTimeoutSec, exclusive: false, beforeReview: true };
    let result: GateResult;
    try {
      result = await runGateChecked({ run: runSetup }, gate, { gateRunId: run.id, cwd: dir, env: {}, logPath: run.logPath, signal }, snapshotOf(dir));
    } catch (error) {
      // Its files differ from the commit before anything has run, for example through .gitattributes.
      if (!(error instanceof OrcError) || error.code !== 'conflict') throw error;
      result = { status: 'failed', exitCode: null, tail: error.message };
      writeFileSync(run.logPath, `[${error.message}]\n`);
    }
    if (skipped.length > 0) appendFileSync(run.logPath, skipped.map(({ path, why }) => `[Not copied from your checkout: ${path}. ${why}]\n`).join(''));
    return { dir, result };
  };

  const missingProgram = async (line: string | null, dir: string): Promise<Verdict | null> => {
    const name = line === null ? null : await findMissingProgram(platform, line, dir);
    return name === null ? null : { kind: 'unavailable', reason: `The program "${name}" was not found on this computer. The project needs it for: ${line}` };
  };

  const check = async (input: CheckInput, runs: ReturnType<typeof createRuns>, first: { id: Id; logPath: string }, dirs: string[], signal: AbortSignal): Promise<Verdict> => {
    const { config, sha, base, project } = input;
    const { dir, result } = await prepare(input, sha, first, dirs, signal);
    if (result.status === 'aborted') return { kind: 'aborted' };
    if (result.status !== 'passed') {
      const missing = await missingProgram(config.setup, dir);
      if (missing) return runs.end(result), missing;
      // The work can be the reason, such as a dependency without its lockfile, or the project itself.
      const again = runs.next(PREPARATION, base, result);
      const onBase = await prepare(input, base, again, dirs, signal);
      if (onBase.result.status === 'aborted') return { kind: 'aborted' };
      runs.end(onBase.result);
      if (onBase.result.status === 'passed') return { kind: 'failed', failed: [failedGate(PREPARATION, result)], skipped: config.gates.map(gate => gate.name) };
      return { kind: 'unavailable', reason: `The project can't be prepared for its checks. It fails on ${project.baseBranch} too, without this work. ${end(onBase.result.tail)}` };
    }

    const failed: FailedGate[] = [];
    let before = result;
    for (const [i, gate] of config.gates.entries()) {
      const run = runs.next(gate.name, sha, before);
      if (gate.exclusive && input.phase === 'verify') await exclusive.turn(signal);
      const options = { gateRunId: run.id, cwd: dir, env: { ...worktreeEnv }, logPath: run.logPath, signal };
      before = await runGateChecked(gates, gate, options, snapshotOf(dir));
      if (before.status === 'aborted') return { kind: 'aborted' };
      if (before.status === 'passed') continue;

      const missing = await missingProgram(gate.run, dir);
      if (missing) return runs.end(before), missing;
      failed.push(failedGate(gate.name, before, !gate.beforeReview));
      // The later gates still run: a worker has only a few passes, so it should learn everything at once.
      // Only in a folder that is no longer the commit, they would say nothing about it.
      const now = await snapshotOf(dir)();
      if (now.head !== sha || now.dirty.length > 0) {
        runs.end(before);
        return { kind: 'failed', failed, skipped: config.gates.slice(i + 1).map(({ name }) => name) };
      }
    }
    runs.end(before);
    return failed.length === 0 ? { kind: 'passed' } : { kind: 'failed', failed, skipped: [] };
  };

  return async (asked, signal) => {
    const { sha, taskId, project, phase, priority } = asked;
    // From here on, only the gates of this phase exist. So a commit that has passed those of the review is not taken for a checked merge.
    const config = { ...asked.config, gates: gatesOf(phase, asked.config.gates) };
    const input = { ...asked, config };
    // Checked before a crash or a pause, or in the other phase. Also without any gate in this phase, where there is nothing to run.
    if (gateEvidence(config, sha, store.read.gateRuns({ taskId, sha })).passed) return { kind: 'passed' };
    mkdirSync(logFolder(dataDir), { recursive: true });
    const runs = createRuns(input);
    const first = await slots.take({ taskId, projectId: project.id, phase, priority }, () => runs.next(PREPARATION, sha, null), signal);
    if (!first) return { kind: 'aborted' };
    const dirs: string[] = [];
    const letOthers = phase === 'merge' && config.gates.some(gate => gate.exclusive) ? exclusive.merging() : null;
    try {
      return await check(input, runs, first, dirs, signal);
    } catch (error) {
      if (signal.aborted) return { kind: 'aborted' };
      throw error;
    } finally {
      // First the folders: with a full disk, storing the end fails until they are gone.
      await Promise.all(dirs.map(folders.giveBack));
      letOthers?.();
      runs.end();
    }
  };
};

/** Ends a run, and with it the use of its slot. */
export const closeRun = (w: Writer, id: Id, { status, exitCode }: Pick<GateResult, 'status' | 'exitCode'>, now: Ms): void => {
  w.finishGateRun(id, { status, exitCode, at: Math.max(now, w.gateRun(id)?.startedAt ?? now) });
  emitRun(w, id, 'gate.finished');
};

const emitRun = (w: Writer, id: Id, type: 'gate.started' | 'gate.finished'): void => {
  const run = w.gateRun(id);
  const project = run && w.task(run.taskId)?.projectId;
  if (!run || !project) return;
  const { logPath: _, ...view } = run;
  w.emit({ type, payload: { run: view }, projectId: project, at: view.endedAt ?? view.startedAt });
};
