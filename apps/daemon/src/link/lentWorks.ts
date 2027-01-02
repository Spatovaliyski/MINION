import {
  applyTurnText,
  KEEP_LENT_WORK_MS,
  LENT_MAX_CHARS,
  LENT_MAX_ENDED,
  LENT_MAX_STEPS,
  OrcError,
  type GateStatus,
  type Id,
  type LentEnd,
  type LentState,
  type LentWork,
  type LinkAgentEvent,
  type LinkMessage,
  type Ms,
  type TimelineItem,
  type TodoList,
  type TurnActivity,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { redactDeep } from '../redact.ts';
import { cut } from '../tasks/text.ts';
import type { JobRef } from './jobs.ts';
import { machineNames } from './lending.ts';

const MAX_REASON = 2000;
const MAX_FILE = 500;

type Step = Extract<TimelineItem, { kind: 'text' | 'tool' }>;
type Turn = Extract<TimelineItem, { kind: 'turn' }>;

interface Kept {
  ref: JobRef;
  epoch: number;
  projectId: Id;
  taskId: Id | null;
  about: Pick<LentWork, 'kind' | 'project' | 'title' | 'role' | 'account'>;
  startedAt: Ms;
  endedAt: Ms | null;
  end: LentEnd | null;
  checks: LentWork['checks'];
  turn: Turn | null;
  steps: { item: Step; revision: number }[];
  /** Of all steps together. */
  chars: number;
  nextSeq: number;
  revision: number;
  isCut: boolean;
  todo: TodoList | null;
  asks: Map<Id, string>;
}

/**
 * What this computer shows its own owner of the work it does for others. In memory alone: no table and no log has it, and it is gone after a
 * restart. Nobody who tells it something has to wait or can fail because of it, and there is no way back from the page to the work.
 */
export interface LentWorks {
  handlers: Pick<Handlers, 'listLentWork' | 'getLentWork'>;
  /** After its record is there. */
  accepted(ref: JobRef, title: string | null): void;
  started(ref: JobRef, turnId: Id): void;
  /** Exactly what the main hears, without secrets and cut to its limits. */
  heard(ref: JobRef, event: LinkAgentEvent): void;
  doing(ref: JobRef, activity: TurnActivity): void;
  asks(ref: JobRef, askId: Id, title: string): void;
  answered(ref: JobRef, askId: Id): void;
  checks(ref: JobRef, names: readonly string[]): void;
  check(ref: JobRef, name: string, status: GateStatus): void;
  /** `check`: how the checks ended. Null: they didn't get that far, or it is a task. */
  ended(ref: JobRef, check: Pick<LinkMessage<'check.done'>, 'failure'> | null): void;
  /** Of a main, one of its projects, or the runs of a task up to `epoch`. */
  forget(of: { machineId: Id; projectId?: Id; taskId?: Id; epoch?: number }): void;
  stop(): void;
}

const keyOf = ({ machineId, jobId }: JobRef): string => `${machineId}/${jobId}`;
const sizeOf = (item: Step): number => (item.kind === 'text' ? item.text.length : item.name.length + item.summary.length);

const stateOf = ({ about, endedAt, checks, turn, asks }: Kept): LentState => {
  if (endedAt !== null) return 'ended';
  if (about.kind === 'check') {
    if (checks.every(({ status }) => status === null)) return 'preparing';
    return checks.every(({ status }) => status !== null && status !== 'running') ? 'finishing' : 'checking';
  }
  if (turn === null) return 'preparing';
  if (turn.state !== 'running') return 'finishing';
  return asks.size > 0 ? 'waiting' : 'working';
};
const ENDS: Record<Exclude<Turn['state'], 'running'>, LentEnd> = { ok: 'done', error: 'failed', limit: 'limit', interrupted: 'stopped' };
const endOf = ({ about, checks, turn }: Kept, check: Parameters<LentWorks['ended']>[1]): LentEnd => {
  if (about.kind !== 'check') return turn === null || turn.state === 'running' ? 'stopped' : ENDS[turn.state];
  if (check === null) return 'stopped';
  return check.failure === null && checks.every(({ status }) => status === 'passed') ? 'done' : 'failed';
};

export const createLentWorks = ({ store, clock, log }: Core): LentWorks => {
  const { read } = store;
  const all = new Map<string, Kept>();
  const timers = new Set<NodeJS.Timeout>();

  const sweep = (): void => {
    const over = [...all].flatMap(([key, { endedAt }]) => (endedAt === null ? [] : [{ key, endedAt }])).sort((a, b) => b.endedAt - a.endedAt);
    for (const [nth, { key, endedAt }] of over.entries()) if (nth >= LENT_MAX_ENDED || endedAt + KEEP_LENT_WORK_MS <= clock()) all.delete(key);
  };
  /** A fault in what is only shown must not reach the work. */
  const safely = (act: () => void): void => {
    try {
      act();
    } catch (error) {
      log('error', 'Work for another computer could not be shown', describeError(error));
    }
  };
  /** Nothing of one that was forgotten: its agent can still say something until it has ended. */
  const change = (ref: JobRef, act: (work: Kept) => void): void =>
    safely(() => {
      const work = all.get(keyOf(ref));
      if (!work) return;
      work.revision++;
      act(work);
    });

  const trim = (work: Kept): void => {
    const { steps } = work;
    let count = 0;
    while (steps.length - count > 1 && (work.chars > LENT_MAX_CHARS || steps.length - count > LENT_MAX_STEPS)) work.chars -= sizeOf(steps[count++]!.item);
    if (count > 0) {
      steps.splice(0, count);
      work.isCut = true;
    }
    const [only] = steps;
    if (work.chars <= LENT_MAX_CHARS || only?.item.kind !== 'text') return;
    only.item = { ...only.item, text: only.item.text.slice(-LENT_MAX_CHARS).replace(/^[\uDC00-\uDFFF]/, '') };
    work.chars = sizeOf(only.item);
    work.isCut = true;
  };
  const put = (work: Kept, at: number, item: Step): void => {
    const { steps, revision } = work;
    const before = steps[at];
    work.chars += sizeOf(item) - (before ? sizeOf(before.item) : 0);
    if (before) steps[at] = { item, revision };
    else steps.push({ item, revision });
    trim(work);
  };

  const hear = (work: Kept, turn: Turn, event: LinkAgentEvent): void => {
    const { steps } = work;
    const { turnId } = turn;
    const at = clock();
    switch (event.type) {
      case 'text_delta':
      case 'text': {
        const { block } = event;
        const index = steps.findLastIndex(({ item }) => item.kind === 'text' && item.turnId === turnId && item.block === block);
        const known = steps[index]?.item as Extract<Step, { kind: 'text' }> | undefined;
        const next = applyTurnText(known, { text: event.text, final: event.type === 'text' });
        return put(work, index, known ? { ...known, ...next } : { kind: 'text', seq: work.nextSeq++, at, turnId, block, ...next });
      }
      case 'tool': {
        const { callId, name, summary, phase, ok } = event;
        const index = steps.findLastIndex(({ item }) => item.kind === 'tool' && item.turnId === turnId && item.callId === callId);
        const known = steps[index]?.item;
        const ended = phase === 'end' ? { status: ok === false ? ('failed' as const) : ('ok' as const), endedAt: at } : { status: 'running' as const };
        return put(work, index, { kind: 'tool', seq: known?.seq ?? work.nextSeq++, at: known?.at ?? at, turnId, callId, name, summary, ...ended });
      }
      case 'todo':
        work.todo = event.steps.length === 0 ? null : { turnId, steps: event.steps, ...(event.usage && { usage: event.usage }) };
        return;
      case 'done':
        work.turn = { ...turn, state: event.outcome, errorKind: event.outcome === 'error' ? event.kind : null, reason: event.outcome === 'ok' ? null : cut(event.text.trim(), MAX_REASON) || null, endedAt: at };
        // Nobody will say any more how these went.
        for (const [index, { item }] of steps.entries()) if (item.kind === 'tool' && item.status === 'running') steps[index] = { item: { ...item, status: 'unknown' }, revision: work.revision };
        return;
    }
  };

  const viewOf = (work: Kept, names: ReadonlyMap<Id, string>): LentWork => ({
    ...work.ref,
    ...work.about,
    givenBy: names.get(work.ref.machineId) ?? '',
    checks: work.checks,
    state: stateOf(work),
    waitsFor: [...work.asks.values()][0] ?? null,
    startedAt: work.startedAt,
    endedAt: work.endedAt,
    end: work.end,
  });

  return {
    handlers: {
      listLentWork: () => {
        sweep();
        const names = machineNames(read);
        const views = [...all.values()].map(work => viewOf(work, names));
        return {
          running: views.filter(({ endedAt }) => endedAt === null).sort((a, b) => a.startedAt - b.startedAt),
          ended: views.filter(({ endedAt }) => endedAt !== null).sort((a, b) => b.endedAt! - a.endedAt!),
        };
      },
      getLentWork: ({ params: { id, jobId }, query: { after } }) => {
        sweep();
        const work = all.get(keyOf({ machineId: id, jobId }));
        if (!work) throw new OrcError('not_found', 'Nothing of this work is kept here any more');
        const { turn, steps, nextSeq, isCut, todo, revision } = work;
        return {
          work: viewOf(work, machineNames(read)),
          turn,
          steps: steps.flatMap(step => (step.revision > after ? [step.item] : [])),
          firstSeq: steps[0]?.item.seq ?? nextSeq,
          isCut,
          todo,
          revision,
        };
      },
    },
    accepted: (ref, title) =>
      safely(() => {
        sweep();
        const job = read.remoteJob(ref.machineId, ref.jobId);
        if (!job) return;
        const { projectId, taskId, kind, epoch, role, accountId, createdAt } = job;
        const copy = read.projectCopies(ref.machineId).find(entry => entry.projectId === projectId);
        const account = accountId === null ? null : read.account(accountId);
        all.set(keyOf(ref), {
          ref,
          epoch,
          projectId,
          taskId,
          about: {
            kind,
            project: copy?.name ?? '',
            title,
            role: role === null ? null : (copy?.roles.find(({ name }) => name === role)?.title ?? role),
            account: account && { alias: account.alias, provider: account.provider },
          },
          startedAt: createdAt,
          endedAt: null,
          end: null,
          checks: [],
          turn: null,
          steps: [],
          chars: 0,
          // The turn is the first.
          nextSeq: 2,
          revision: 0,
          isCut: false,
          todo: null,
          asks: new Map(),
        });
      }),
    started: (ref, turnId) =>
      change(ref, work => {
        work.turn = { kind: 'turn', seq: 1, at: clock(), turnId, state: 'running', errorKind: null, reason: null, endedAt: null };
      }),
    heard: (ref, event) => change(ref, work => void (work.turn?.state === 'running' && hear(work, work.turn, event))),
    doing: (ref, activity) =>
      change(ref, work => {
        if (work.turn?.state !== 'running') return;
        const what = redactDeep(activity);
        work.turn = { ...work.turn, activity: { at: clock(), what: what.kind === 'writing' && what.file !== null ? { ...what, file: cut(what.file, MAX_FILE) } : what } };
      }),
    asks: (ref, askId, title) => change(ref, ({ asks }) => void asks.set(askId, title)),
    answered: (ref, askId) => change(ref, ({ asks }) => void asks.delete(askId)),
    checks: (ref, names) => change(ref, work => void (work.checks = names.map(name => ({ name, status: null })))),
    check: (ref, name, status) => change(ref, work => void (work.checks = work.checks.map(check => (check.name === name ? { name, status } : check)))),
    ended: (ref, check) =>
      change(ref, work => {
        if (work.endedAt !== null) return;
        work.end = endOf(work, check);
        work.endedAt = clock();
        work.asks.clear();
        sweep();
        const timer = setTimeout(() => {
          timers.delete(timer);
          sweep();
        }, KEEP_LENT_WORK_MS + 1000);
        timer.unref();
        timers.add(timer);
      }),
    forget: ({ machineId, projectId, taskId, epoch = Infinity }) => {
      for (const [key, work] of all) {
        if (work.ref.machineId === machineId && (projectId === undefined || work.projectId === projectId) && (taskId === undefined || (work.taskId === taskId && work.epoch <= epoch))) all.delete(key);
      }
    },
    stop: () => {
      timers.forEach(clearTimeout);
      timers.clear();
      all.clear();
    },
  };
};
