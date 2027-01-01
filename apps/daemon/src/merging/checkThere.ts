import { appendFileSync, mkdirSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { MAX_SHARED_NAME, type Id, type RemoteJobRecord } from '@orc/contracts';
import { clockTime } from '@orc/core';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import type { CheckNews, CheckOrder, ChecksThere } from '../link/checksThere.ts';
import { createStreamRedactor, redact } from '../redact.ts';
import { setWait } from '../tasks/steps.ts';
import { cut } from '../tasks/text.ts';
import { failedGate, type CheckInput, type FailedGate, type Verdict } from './checkRun.ts';
import type { Report } from './jobs.ts';
import { logFolder, readEnd } from './logs.ts';
import { PREPARATION } from './preparation.ts';
import { createRuns } from './runs.ts';

/** Of the log of a gate that ended before the app was started again. */
const TAIL_BYTES = 50_000;

/** What a check on a helper came to. Without a verdict, nothing was found out about the work. */
export type ThereVerdict =
  | Extract<Verdict, { kind: 'passed' | 'failed' | 'aborted' }>
  | { kind: 'refused' | 'lost' }
  /** It can't run there. `isPassing`: perhaps later. */
  | { kind: 'unfit'; isPassing: boolean; reason: string };

/** Has one helper check a commit, and stores what it says as runs of its own. `input.config` has only the gates that it may run. */
export const createCheckThere = ({ core, report, closing }: { core: Core; report: Report; closing: AbortSignal }) => {
  const { store, clock, dataDir } = core;

  return async (there: ChecksThere, input: CheckInput, place: { machineId: Id; isForeign: boolean } | RemoteJobRecord, signal: AbortSignal): Promise<ThereVerdict> => {
    const { project, taskId, sha, base, config } = input;
    const { machineId } = place;
    const { read } = store;
    const name = cut(read.machine(machineId)?.name ?? 'another computer', MAX_SHARED_NAME);
    mkdirSync(logFolder(dataDir), { recursive: true });

    const job = 'direction' in place ? place : null;
    const before = job ? read.gateRuns({ taskId, sha }).filter(run => run.machineId === machineId && run.configHash === config.hash && run.startedAt >= job.createdAt) : [];
    const open = before.find(({ status }) => status === 'running') ?? null;
    const runs = createRuns(core, input, machineId, open?.id ?? null);
    let logPath = open?.logPath ?? null;

    const sendsIgnored = read.projectHelpers(project.id).some(helper => helper.machineId === machineId && helper.sendIgnoredFiles);
    const lacks = project.copyFiles.length > 0 && !sendsIgnored ? `Ignored files (${cut(project.copyFiles.join(', '), 200)}) were not sent there, because that is switched off for this project and computer.` : '';
    const about = (computer: string): string => `[Ran on ${computer}.${lacks === '' ? '' : ` ${lacks}`}]`;
    const write = (text: string): void => {
      if (logPath !== null) appendFileSync(logPath, text);
    };
    /** A character or a secret can be split between two pieces of a log. */
    const newPrinted = () => ({ decoder: new StringDecoder('utf8'), redactor: createStreamRedactor() });
    let printed = newPrinted();
    const begin = (gate: string): void => {
      printed = newPrinted();
      logPath = runs.next(gate, sha, gate === PREPARATION ? null : { status: 'passed', exitCode: 0 }).logPath;
      write(`${about(name)}\n`);
    };

    const said = new Set<string>();
    const failed: FailedGate[] = [];
    /** An agent reads this, perhaps one on a helper, and those never learn of each other. */
    const note = (gate: string, status: FailedGate['status'] | 'passed', exitCode: number | null, tail: string): void => {
      said.add(gate);
      if (status !== 'passed') failed.push(failedGate(gate, { status, exitCode, tail: `${tail.trimEnd()}\n${about('another computer')}` }));
    };
    for (const { gate, status, exitCode, logPath: file } of before) {
      if (gate !== PREPARATION && status !== 'running' && status !== 'aborted') note(gate, status, exitCode, readEnd(file, TAIL_BYTES)?.text ?? '');
    }

    let isExplained = false;
    const explain = (until: number | null): void => {
      if (until === null && !isExplained) return;
      isExplained = until !== null;
      const text = until === null ? '' : `Checked on ${name}, which is not connected right now. If it isn't back at ${clockTime(until, clock())}, the check begins again`;
      store.tx(w => {
        if (w.task(taskId)?.state === 'verifying') setWait(w, taskId, until === null ? [] : [{ code: 'machine_offline', text, until, machineId }], until, clock());
      });
    };
    const news: CheckNews = {
      began: () => begin(PREPARATION),
      gate: (gate, status, exitCode, tail) => {
        if (status === 'running') return begin(gate);
        write(printed.redactor.push(printed.decoder.end()) + printed.redactor.end());
        note(gate, status, exitCode, tail);
        runs.end({ status, exitCode });
      },
      log: (_, bytes) => write(printed.redactor.push(printed.decoder.write(bytes))),
      away: explain,
    };
    const order: CheckOrder = {
      projectId: project.id,
      taskId,
      sha,
      base,
      configHash: need(config.hash, 'config'),
      setupMs: config.setupTimeoutSec * 1000,
      gates: config.gates.map(gate => ({ name: gate.name, timeoutMs: gate.timeoutSec * 1000 })),
    };

    // Its own limits are watched there, and a helper that is away says so with the task.
    report(signal, `the checks on ${name}`, null);
    let isKept = false;
    try {
      const end = await (job
        ? there.goOn(job, order, said, open && open.gate !== PREPARATION ? open.gate : null, news, signal, closing)
        : there.run(order, place as { machineId: Id; isForeign: boolean }, news, signal, closing));
      // It goes on there while this app is closed.
      isKept = closing.aborted;
      if (end.kind === 'failed') {
        const reason = `${end.note.trimEnd()}${lacks === '' ? '' : `\n${lacks}`}`;
        write(`[${redact(reason)}]\n`);
        if (end.problem !== 'setup') return { kind: 'unfit', isPassing: end.problem === 'disk', reason };
        runs.end({ status: 'failed', exitCode: null });
        return { kind: 'failed', failed: [failedGate(PREPARATION, { status: 'failed', exitCode: null, tail: reason })], skipped: config.gates.map(gate => gate.name) };
      }
      if (end.kind !== 'done') return end;
      const missing = config.gates.flatMap(gate => (said.has(gate.name) ? [] : [gate.name]));
      if (failed.length > 0) return { kind: 'failed', failed, skipped: missing };
      return missing.length === 0 ? { kind: 'passed' } : { kind: 'unfit', isPassing: false, reason: `${name} gave no result for ${missing.join(', ')}` };
    } finally {
      report(signal, 'the steps after the gates');
      if (!isKept) {
        runs.end();
        explain(null);
      }
    }
  };
};
