import type { GateStatus, LentEnd, LentState, LentWork, LentWorkPage, MachineView, TimelineItem } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { linkedMachines } from './machines';
import type { ShownStatus } from './taskStatus';

/** Something runs here for a main, or could. */
export const worksForOthers = (machines: readonly MachineView[]): boolean => linkedMachines(machines).some(({ lending, running }) => lending.mode !== 'off' || running.here > 0);

/** How much runs here for all of them together. */
export const runsForOthers = (machines: readonly MachineView[]): number => machines.reduce((sum, { running }) => sum + running.here, 0);

const STATES: Record<Exclude<LentState, 'ended'>, ShownStatus> = { preparing: 'checking', working: 'working', checking: 'checking', waiting: 'waiting', finishing: 'checking' };
const ENDS: Record<LentEnd, ShownStatus> = { done: 'done', failed: 'failed', limit: 'failed', stopped: 'cancelled' };
export const GATE_LOOKS: Record<GateStatus, ShownStatus> = { running: 'checking', passed: 'done', failed: 'failed', timeout: 'failed', aborted: 'closed' };

/** How the state of it looks, and whether something moves on by itself. */
export const lentLook = ({ state, end }: Pick<LentWork, 'state' | 'end'>): { status: ShownStatus; isMoving: boolean } =>
  state === 'ended' ? { status: ENDS[end ?? 'stopped'], isMoving: false } : { status: STATES[state], isMoving: state !== 'waiting' };

export const lentStateText = ({ state, end, givenBy, checks }: Pick<LentWork, 'state' | 'end' | 'givenBy' | 'checks'>, t: TFunction): string => {
  if (state === 'ended') return t(`lentWork.end.${end ?? 'stopped'}`);
  const check = state === 'checking' ? checks.find(({ status }) => status === 'running') : undefined;
  return check ? t('lentWork.state.checking_one', { check: check.name }) : t(`lentWork.state.${state}`, { name: givenBy });
};

/** A check has no title, and a main doesn't have to say that of a task. */
export const lentTitle = ({ title, kind }: Pick<LentWork, 'title' | 'kind'>, t: TFunction): string => title ?? t(kind === 'check' ? 'lentWork.a_check' : 'lentWork.a_task');

/** What was known with what is new: changed steps take the place of their old ones, and those that are no longer kept go. */
export const withNews = (items: readonly TimelineItem[], { turn, steps, firstSeq }: Pick<LentWorkPage, 'turn' | 'steps' | 'firstSeq'>): readonly TimelineItem[] => {
  const all = new Map(items.filter(({ seq, kind }) => kind !== 'turn' && seq >= firstSeq).map(item => [item.seq, item]));
  for (const step of steps) all.set(step.seq, step);
  return [...(turn ? [turn] : []), ...[...all.values()].sort((a, b) => a.seq - b.seq)];
};
