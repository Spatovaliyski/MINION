import { HELPER_GRACE_MS, type GateRunView, type Id, type LendMode, type MachineView, type Ms, type ProjectView, type TaskView } from '@orc/contracts';
import { formatTime } from './dateFormat';
import type { Line } from './taskLine';
import { isOver } from './taskStatus';

/** Still linked, or cut off in a way the owner has to know about. Unlinked ones are kept only for their names. */
export const shownMachines = (machines: readonly MachineView[]): MachineView[] => machines.filter(({ state }) => state !== 'unlinked');

/** Those that could do something. */
export const linkedMachines = (machines: readonly MachineView[]): MachineView[] => shownMachines(machines).filter(({ state }) => state !== 'key_copied');

/** What it does for this computer. Nothing until it has said so. */
export const offeredBy = ({ offer }: MachineView): LendMode => offer?.mode ?? 'off';

/** Two can help each other, so both can be true. */
export const partsOf = (machine: MachineView): ('helper' | 'main')[] => [
  ...(offeredBy(machine) === 'off' ? [] : (['helper'] as const)),
  ...(machine.lending.mode === 'off' ? [] : (['main'] as const)),
];

/** It gives this computer work to hand out, or is still at some. Any number of them, in the order they were paired. */
export const helpersIn = (machines: readonly MachineView[]): MachineView[] => linkedMachines(machines).filter(machine => offeredBy(machine) !== 'off' || machine.running.there > 0);

/** The slots it has for all its linked computers and how many of them are taken, also by others that share them. Null while it can't take anything. */
export const slotsOf = ({ state, offer, running }: MachineView): { used: number; free: number; total: number } | null =>
  state === 'connected' && offer !== null && offer.mode !== 'off'
    ? {
        // It may not have said yet that it has begun what it was given last. More can run than there are slots, after its owner chose fewer.
        used: Math.max(offer.slots - offer.free, running.there),
        free: Math.max(0, Math.min(offer.free, offer.slots - running.there)),
        total: offer.slots,
      }
    : null;

/** The same of several together. Null where none of them can take anything. */
export const allSlots = (machines: readonly MachineView[]): { used: number; total: number } | null => {
  const known = machines.flatMap(machine => slotsOf(machine) ?? []);
  return known.length === 0 ? null : known.reduce((sum, { used, total }) => ({ used: sum.used + used, total: sum.total + total }), { used: 0, total: 0 });
};

/** This computer decides about the project. Otherwise nothing of it can be changed here, only read, until the owner has chosen. */
export const decidesHere = ({ main }: Pick<ProjectView, 'main'>): boolean => main === undefined || main.state === 'here' || main.state === 'moving';

/** Where something of the task runs now or waits to go on, when that is a helper. Nothing runs of one that is over. */
export const placeOfTask = (task: Pick<TaskView, 'id' | 'state' | 'machineId'>, gateRuns: readonly GateRunView[] = []): Id | undefined => {
  if (isOver(task)) return undefined;
  const check = gateRuns.find(run => run.taskId === task.id && run.status === 'running');
  return check ? check.machineId : task.machineId;
};

/** Has work of helpers that are gone, which runs on this computer only after an approval or when the owner says so. */
export const isLeftBehind = ({ state, wait }: Pick<TaskView, 'state' | 'wait'>): boolean =>
  (state === 'ready' || state === 'verifying') && wait.some(({ code }) => code === 'machine_lost');

/**
 * What to say of a task whose helper doesn't answer: that it is so, and what happens next. Null while the helper is there.
 * Finished work of it is kept and then waits for the owner. Without any, the task starts again elsewhere, or waits for the helper that it
 * was chosen for.
 */
export const silenceOf = (task: Pick<TaskView, 'state' | 'machineId' | 'headSha' | 'runsOn'>, machines: readonly MachineView[], now: Ms): Line | null => {
  if (task.state !== 'ready' && task.state !== 'running' && task.state !== 'verifying') return null;
  const machine = machines.find(({ id }) => id === task.machineId);
  if (!machine || machine.state === 'connected') return null;
  const ends = (machine.lastSeenAt ?? 0) + HELPER_GRACE_MS;
  const key = task.headSha !== null ? 'linked.task.silent_kept' : task.runsOn === machine.id ? 'linked.task.silent_chosen' : 'linked.task.silent';
  return ends > now ? { key: `${key}_until`, values: { name: machine.name, time: formatTime(ends) } } : { key, values: { name: machine.name } };
};

/** The computers that checked a commit, as they say themselves. Proves nothing for a merge. */
const checkedOn = (gateRuns: readonly GateRunView[], sha: string | null): Id[] => [
  ...new Set(gateRuns.flatMap(({ machineId, status, sha: of }) => (machineId !== undefined && of === sha && status !== 'aborted' ? [machineId] : []))),
];

/** What the owner has to know before approving work of helpers: who made it, who checked it, and where it runs then. A key with its values. */
export const reviewLine = (makers: readonly Id[], gateRuns: readonly GateRunView[], sha: string | null, hasGates: boolean, nameOf: (id: Id) => string): [key: string, values: Record<string, string>] => {
  const names = makers.map(nameOf).join(', ');
  if (!hasGates) return ['linked.task.review_no_checks', { names }];
  const checked = checkedOn(gateRuns, sha).map(nameOf).join(', ');
  return checked === '' ? ['linked.task.review', { names }] : ['linked.task.review_checked', { names, checked }];
};
