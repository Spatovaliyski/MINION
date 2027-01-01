import { gateEvidence, gatesOf } from '@orc/core';
import { DEFAULT_HELPER_GATES, type Id, type Ms, type Reader, type Sha, type TaskRecord, type WaitReason } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import type { ChecksThere } from '../link/checksThere.ts';
import type { CheckCommit, CheckHere, CheckInput, Verdict } from './checkRun.ts';
import { createCheckThere } from './checkThere.ts';
import type { Report } from './jobs.ts';
import { PREPARATION } from './preparation.ts';

/** How long a helper that can't prepare a project isn't asked again for the same config. */
const UNFIT_MS: Ms = 30 * 60_000;

/** What a helper made is its own programs. They run here only when the owner has agreed to this commit, or to going on here with the task. */
const mayRunHere = (read: Reader, { id, fromHelper }: TaskRecord, sha: Sha): boolean => !fromHelper || read.mergeApproval(id, sha) !== null;

const noHelper = (read: Reader, { projectId, machineId, makers }: TaskRecord, there: ChecksThere | null): WaitReason => {
  const madeOn = (id: Id): string => read.machine(id)?.name ?? 'another computer';
  if (machineId !== null) {
    const name = madeOn(machineId);
    const why = there ? there.absence(projectId, machineId) : 'offline';
    const until = why === 'offline' ? 'They wait until it is connected' : why === 'off' ? 'It takes no checks of this project now' : 'They wait until it has room for them';
    return { code: 'machine_offline', text: `Made on ${name} and not approved yet, so its checks run there. ${until}`, until: null, machineId };
  }
  const [maker] = makers;
  const text = `Made on ${maker === undefined ? 'another computer' : madeOn(maker)} and not approved yet. Its checks wait for a computer that may run them`;
  return { code: 'machine_lost', text, until: null, ...(maker !== undefined && { machineId: maker }) };
};

/** A worker has only a few passes, so it learns at once what failed on either side. */
const joined = (there: Extract<Verdict, { kind: 'failed' }>, here: Verdict): Verdict => {
  if (here.kind === 'failed') return { kind: 'failed', failed: [...there.failed, ...here.failed], skipped: [...there.skipped, ...here.skipped] };
  return here.kind === 'aborted' ? here : there;
};

export interface Checks {
  check: CheckCommit;
  /** Whether a helper could begin with the checks of this task now. */
  hasPlace(taskId: Id): boolean;
}

/**
 * The one door to the checks of a commit. It knows which gates count in which phase, whether they have run already, and
 * which computer may run them. Before the review, a helper does those that the project lends out, as soon as it has room. Before a
 * merge, and whenever no helper can, all of them run here.
 */
export const createChecks = ({ core, here, helpers, report, closing }: { core: Core; here: CheckHere; helpers: () => ChecksThere | null; report: Report; closing: AbortSignal }): Checks => {
  const { store, clock, log } = core;
  const { read } = store;
  const checkThere = createCheckThere({ core, report, closing });
  /** Helpers that could not run the checks of a project, by all that this depends on. */
  const unfit = new Map<string, Ms>();
  const unfitKey = (machineId: Id, { project, config }: CheckInput): string =>
    JSON.stringify([machineId, project.id, config.hash, read.projectHelpers(project.id).find(helper => helper.machineId === machineId)?.sendIgnoredFiles]);
  const isUnfit = (key: string): boolean => Math.abs(clock() - (unfit.get(key) ?? -Infinity)) < UNFIT_MS;

  const madeBy = ({ id, makers }: TaskRecord, sha: Sha) => ({ makers, isApproved: read.mergeApproval(id, sha) !== null });
  const onlyHere = async (input: CheckInput, signal: AbortSignal, giveWay?: AbortSignal): Promise<Verdict | { kind: 'gave_way' }> => here(input, signal, giveWay);

  /** Here, unless a helper gets room before there is a slot. */
  const hereOrThere = async (input: CheckInput, hasRoom: () => boolean, signal: AbortSignal): Promise<Verdict | { kind: 'gave_way' }> => {
    const turn = new AbortController();
    const unsubscribe = store.subscribe(events => {
      if (!events.some(({ type }) => type === 'machine.updated' || type === 'machine.paired')) return;
      // Not inside of the transaction that says so.
      setImmediate(() => void (!turn.signal.aborted && hasRoom() && turn.abort()));
    });
    try {
      return await onlyHere(input, signal, turn.signal);
    } finally {
      unsubscribe();
    }
  };

  const check: CheckCommit = async (asked, signal) => {
    const { sha, taskId, phase, project } = asked;
    // From here on, only the gates of this phase exist. So a commit that has passed those of the review is not taken for a checked merge.
    const config = { ...asked.config, gates: gatesOf(phase, asked.config.gates) };
    const input = { ...asked, config };
    const hasPassed = (gates = config.gates): boolean => gateEvidence({ ...config, gates }, sha, read.gateRuns({ taskId, sha }), phase === 'merge' ? 'here' : 'any').passed;
    // Checked before a crash or a pause, or in the other phase. Also without any gate in this phase, where there is nothing to run.
    if (hasPassed()) return { kind: 'passed' };
    const all = async (): Promise<Verdict> => (await onlyHere(input, signal)) as Verdict;
    // The last check is always this computer's own. Somebody has approved the work by then.
    if (phase === 'merge') return all();
    const task = need(read.task(taskId), 'task');
    const isMine = mayRunHere(read, task, sha);
    const there = helpers();
    if (!there || read.projectHelpers(project.id).length === 0) return isMine ? all() : { kind: 'waiting', reason: noHelper(read, task, there) };

    // Nothing of what may not run here is left for here, so a helper does all of it.
    const lent = read.project(project.id)?.helperGates ?? DEFAULT_HELPER_GATES;
    const isLent = ({ name }: { name: string }): boolean => !isMine || lent.includes(name);
    const shared = { ...input, config: { ...config, gates: config.gates.filter(isLent) } };
    const own = { ...input, config: { ...config, gates: config.gates.filter(gate => !isLent(gate)) } };
    const ownPart = async (): Promise<Verdict> => (hasPassed(own.config.gates) ? { kind: 'passed' } : ((await onlyHere(own, signal)) as Verdict));
    if (shared.config.gates.length === 0) return all();

    const places = (): Id[] => there.places(project.id, madeBy(task, sha)).filter(machineId => !isUnfit(unfitKey(machineId, input)));
    let leftOver = there.leftOver({ taskId, sha, configHash: config.hash ?? '', gates: shared.config.gates.map(({ name }) => name) });
    let lastReason: string | null = null;
    for (;;) {
      if (signal.aborted) return { kind: 'aborted' };
      if (!leftOver && hasPassed(shared.config.gates)) return ownPart();
      const machineId = leftOver?.machineId ?? places()[0];
      if (machineId === undefined) {
        if (!isMine) return lastReason === null ? { kind: 'waiting', reason: noHelper(read, task, there) } : { kind: 'unavailable', reason: lastReason };
        const verdict = await hereOrThere(input, () => places().length > 0, signal);
        if (verdict.kind === 'gave_way') continue;
        return verdict;
      }
      const isForeign = !madeBy(task, sha).isApproved && task.makers.some(maker => maker !== machineId);
      const verdict = await checkThere(there, shared, leftOver ?? { machineId, isForeign }, signal);
      leftOver = null;
      if (verdict.kind === 'aborted') return verdict;
      if (verdict.kind === 'passed') return ownPart();
      if (verdict.kind === 'failed') {
        // Without its folder, nothing would be different here.
        if (own.config.gates.length === 0 || verdict.failed.some(({ gate }) => gate === PREPARATION)) return { ...verdict, skipped: config.gates.flatMap(({ name }) => (verdict.failed.some(({ gate }) => gate === name) || (!verdict.skipped.includes(name) && isLent({ name })) ? [] : [name])) };
        return joined(verdict, await ownPart());
      }
      // It has said so itself, and is asked again when it says something new.
      if (verdict.kind === 'refused') continue;
      if (verdict.kind !== 'unfit') {
        there.rest(machineId);
        continue;
      }
      const name = read.machine(machineId)?.name ?? 'another computer';
      log('warn', 'A helper could not run a check', { machineId, projectId: project.id });
      lastReason = verdict.isPassing ? null : `The checks can't run on ${name}. ${verdict.reason}`;
      // For work that may not run here, the reason goes to the owner, and it is tried again when they want it.
      if (!verdict.isPassing && isMine) unfit.set(unfitKey(machineId, input), clock());
      else there.rest(machineId);
    }
  };

  return {
    check,
    hasPlace: taskId => {
      const task = read.task(taskId);
      return task !== null && task.headSha !== null && (helpers()?.places(task.projectId, madeBy(task, task.headSha)).length ?? 0) > 0;
    },
  };
};
