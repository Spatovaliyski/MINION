import type { GateResult } from '@orc/gates';
import type { GatePhase, GateRunRecord, Id, Ms, ProjectConfig, Sha, Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { logPathOf } from './logs.ts';

type Result = Pick<GateResult, 'status' | 'exitCode'>;

/** The stored runs of one check. */
export interface Runs {
  /** One ends in the transaction in which the next begins, so its slot is never free in between. */
  next(gate: string, sha: Sha, before: Result | null): Pick<GateRunRecord, 'id' | 'logPath'>;
  /** Whatever has no result by now was not finished. */
  end(result?: Result): void;
}

/** `machineId`: the helper that does them. Left out: this computer. `open`: one that an earlier start of the app has begun. */
export const createRuns = (
  { store, clock, newId, dataDir }: Pick<Core, 'store' | 'clock' | 'newId' | 'dataDir'>,
  { taskId, phase, config }: { taskId: Id; phase: GatePhase; config: Pick<ProjectConfig, 'hash'> },
  machineId?: Id,
  open: Id | null = null,
): Runs => {
  const finish = (w: Writer, { status, exitCode }: Result): void => {
    if (open === null) return;
    closeRun(w, open, { status, exitCode }, clock());
    open = null;
  };
  return {
    next: (gate, sha, before) =>
      store.tx(w => {
        if (before) finish(w, before);
        const id = newId();
        const logPath = logPathOf(dataDir, id);
        // The newest run of a gate counts, and that must stay true when the clock is set back.
        const startedAt = w.gateRuns({ taskId, sha }).reduce((latest, run) => Math.max(latest, run.startedAt), clock());
        w.startGateRun({ id, taskId, phase, gate, sha, configHash: config.hash, startedAt, logPath, ...(machineId !== undefined && { machineId }) });
        open = id;
        emitRun(w, id, 'gate.started');
        return { id, logPath };
      }),
    end: (result = { status: 'aborted', exitCode: null }) => {
      if (open !== null) store.tx(w => finish(w, result));
    },
  };
};

/** Ends a run, and with it the use of its slot. */
export const closeRun = (w: Writer, id: Id, { status, exitCode }: Result, now: Ms): void => {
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
