import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_CONFLICTS, MAX_CORRECTIVE_PASSES, MAX_UNASKED_INTERRUPTIONS, taskStateSchema, type ErrorKind, type TaskCore, type TaskEvent, type TaskState } from '@orc/contracts';
import { transition, turnEndEvent } from '../index.ts';

const task = (state: TaskState, patch: Partial<TaskCore> = {}): TaskCore => ({
  state,
  correctivePasses: 0,
  conflicts: 0,
  errorCount: 0,
  nudges: 0,
  interruptions: 0,
  mergeRecorded: false,
  ...patch,
});

const errorKinds: ErrorKind[] = ['auth', 'overloaded', 'context_full', 'session_lost', 'sandbox', 'process', 'other'];
const events: TaskEvent[] = [
  { t: 'dispatched' },
  { t: 'submitted' },
  { t: 'reported' },
  { t: 'submitted_unread' },
  { t: 'asked_lead' },
  { t: 'turn_ended_without_result' },
  { t: 'turn_limit' },
  { t: 'turn_interrupted', asked: true },
  { t: 'turn_interrupted', asked: false },
  { t: 'setup_failed' },
  ...errorKinds.map(kind => ({ t: 'turn_error', kind }) as const),
  { t: 'gates_passed' },
  { t: 'nothing_changed' },
  { t: 'gates_failed' },
  { t: 'closed', by: 'lead' },
  { t: 'closed', by: 'owner' },
  { t: 'changes_requested', by: 'lead' },
  { t: 'changes_requested', by: 'owner' },
  { t: 'merge_approved' },
  { t: 'report_accepted', by: 'lead' },
  { t: 'merge_recorded' },
  { t: 'merge_conflict' },
  { t: 'base_moved' },
  { t: 'base_blocked' },
  { t: 'checks_unavailable' },
  { t: 'merged' },
  { t: 'owner_answered' },
  { t: 'lead_freed' },
  { t: 'taken_back' },
  { t: 'cancelled' },
];

/** Every legal pair and where it leads from a task without failures. Everything else must be refused. */
const legal: Record<TaskState, Partial<Record<TaskEvent['t'], TaskState>>> = {
  ready: { dispatched: 'running', taken_back: 'verifying', cancelled: 'cancelled' },
  running: {
    submitted: 'verifying',
    merge_conflict: 'ready',
    reported: 'review',
    submitted_unread: 'ready',
    asked_lead: 'ready',
    turn_ended_without_result: 'ready',
    turn_limit: 'ready',
    turn_interrupted: 'ready',
    setup_failed: 'needs_owner',
    turn_error: 'ready',
    cancelled: 'cancelled',
  },
  verifying: { gates_passed: 'review', nothing_changed: 'review', gates_failed: 'ready', checks_unavailable: 'needs_owner', cancelled: 'cancelled' },
  review: { changes_requested: 'ready', merge_approved: 'merging', closed: 'closed', report_accepted: 'accepted', cancelled: 'cancelled' },
  merging: {
    merge_recorded: 'merging',
    merge_conflict: 'ready',
    gates_failed: 'ready',
    base_moved: 'merging',
    base_blocked: 'merging',
    checks_unavailable: 'needs_owner',
    cancelled: 'cancelled',
  },
  needs_owner: { owner_answered: 'ready', lead_freed: 'ready', cancelled: 'cancelled' },
  merged: {},
  closed: {},
  accepted: {},
  cancelled: {},
};

const after = (from: TaskCore, event: TaskEvent) => {
  const result = transition(from, event);
  if (!result.ok) throw new Error(`${event.t} was refused in ${from.state}`);
  return result;
};

describe('transition', () => {
  const pairs = taskStateSchema.options.flatMap(state => events.map(event => ({ state, event, name: JSON.stringify(event) })));

  it.each(pairs)('$state + $name', ({ state, event }) => {
    const target = legal[state][event.t];
    const result = transition(task(state), event);
    if (target === undefined) expect(result).toEqual({ ok: false, code: 'illegal_transition' });
    else expect(result).toMatchObject({ ok: true, next: { state: target } });
  });

  it('allows only the end of the merge once it is recorded', () => {
    const recorded = task('merging', { mergeRecorded: true });
    const allowed = events.filter(event => transition(recorded, event).ok).map(event => event.t);
    expect(allowed).toEqual(['base_moved', 'base_blocked', 'merged']);
    expect(after(recorded, { t: 'merged' }).next.state).toBe('merged');
    expect(after(recorded, { t: 'base_moved' }).next).toMatchObject({ state: 'merging', mergeRecorded: false });
    expect(after(recorded, { t: 'base_blocked' }).next).toMatchObject({ state: 'merging', mergeRecorded: false });
  });

  it.each([
    ['verifying', { t: 'gates_failed' }],
    ['merging', { t: 'gates_failed' }],
    ['review', { t: 'changes_requested', by: 'lead' }],
  ] as const)('%s: %o uses a pass, and the third goes to the owner', (state, event) => {
    expect(after(task(state), event).next).toMatchObject({ state: 'ready', correctivePasses: 1 });
    expect(after(task(state, { correctivePasses: MAX_CORRECTIVE_PASSES }), event).next).toMatchObject({
      state: 'needs_owner',
      correctivePasses: MAX_CORRECTIVE_PASSES,
    });
  });

  it.each(['running', 'merging'] as const)('%s: a conflict uses no pass, and only after several the owner hears of it', state => {
    const before = task(state, { correctivePasses: MAX_CORRECTIVE_PASSES });
    expect(after(before, { t: 'merge_conflict' })).toMatchObject({ next: { state: 'ready', correctivePasses: MAX_CORRECTIVE_PASSES, conflicts: 1 }, effects: [{ e: 'wake', who: 'task' }] });
    expect(after({ ...before, conflicts: MAX_CONFLICTS }, { t: 'merge_conflict' })).toMatchObject({ next: { state: 'needs_owner' }, effects: [{ e: 'wake', who: 'lead' }] });
  });

  it('takes a report from its worker to the review and to its end, without checks or a merge', () => {
    const reported = after(task('running', { nudges: 1, errorCount: 1, interruptions: 1 }), { t: 'reported' });
    expect(reported).toMatchObject({ next: { state: 'review', nudges: 0, errorCount: 0, interruptions: 0 }, effects: [{ e: 'wake', who: 'lead' }] });
    expect(after(reported.next, { t: 'report_accepted', by: 'lead' })).toMatchObject({ next: { state: 'accepted', mergeRecorded: false }, effects: [{ e: 'release_holds' }] });
    // The lead learns from the answer to its own call.
    expect(after(reported.next, { t: 'report_accepted', by: 'owner' }).effects).toContainEqual({ e: 'wake', who: 'lead' });
  });

  it('lets the owner request changes without limit or cost', () => {
    const spent = task('review', { correctivePasses: MAX_CORRECTIVE_PASSES });
    expect(after(spent, { t: 'changes_requested', by: 'owner' }).next).toEqual({ ...spent, state: 'ready' });
  });

  it('does not use a pass when the checks could not run', () => {
    expect(after(task('verifying', { correctivePasses: 1 }), { t: 'checks_unavailable' }).next.correctivePasses).toBe(1);
  });

  it.each(errorKinds)('a %s error counts only when it can be the fault of the task', kind => {
    const excused = ['auth', 'overloaded', 'sandbox'].includes(kind);
    expect(after(task('running'), { t: 'turn_error', kind }).next).toMatchObject({ state: 'ready', errorCount: excused ? 0 : 1 });
    expect(after(task('running', { errorCount: 1 }), { t: 'turn_error', kind }).next).toMatchObject(
      excused ? { state: 'ready', errorCount: 1 } : { state: 'needs_owner', errorCount: 2 },
    );
  });

  it('reminds once, then goes to the owner', () => {
    const first = after(task('running'), { t: 'turn_ended_without_result' });
    expect(first.next).toMatchObject({ state: 'ready', nudges: 1 });
    expect(first.effects).toContainEqual({ e: 'wake', who: 'task' });
    expect(after(task('running', { nudges: 1 }), { t: 'turn_ended_without_result' }).next.state).toBe('needs_owner');
  });

  it('sends the third interruption that nobody asked for to the owner', () => {
    const interrupt = (interruptions: number, asked: boolean) => after(task('running', { interruptions }), { t: 'turn_interrupted', asked });
    expect(MAX_UNASKED_INTERRUPTIONS).toBe(3);
    expect(interrupt(0, false).next).toEqual(task('ready', { interruptions: 1 }));
    expect(interrupt(1, false).next).toEqual(task('ready', { interruptions: 2 }));
    expect(interrupt(2, false)).toMatchObject({ next: { state: 'needs_owner', interruptions: 3 }, effects: [{ e: 'wake', who: 'lead' }] });
    // A Stop proves nothing about the task, neither good nor bad.
    expect(interrupt(2, true).next).toEqual(task('ready', { interruptions: 2 }));
  });

  it.each([{ t: 'turn_limit' }, { t: 'turn_error', kind: 'overloaded' }, { t: 'turn_error', kind: 'process' }] as const)(
    '%o does not end a row of interruptions',
    event => expect(after(task('running', { interruptions: 2 }), event).next.interruptions).toBe(2),
  );

  it('asks the owner about a worktree that could not be prepared, without any cost for the worker', () => {
    const counters = { correctivePasses: 1, errorCount: 1, nudges: 1, interruptions: 1 };
    expect(after(task('running', counters), { t: 'setup_failed' })).toMatchObject({
      next: task('needs_owner', counters),
      effects: [{ e: 'wake', who: 'lead' }],
    });
  });

  it.each(['submitted', 'submitted_unread', 'asked_lead'] as const)('%s ends a row of errors, reminders and interruptions', t => {
    expect(after(task('running', { errorCount: 1, nudges: 1, interruptions: 2 }), { t }).next).toMatchObject({ errorCount: 0, nudges: 0, interruptions: 0 });
  });

  it('ends a row of interruptions with any turn that ended ok', () => {
    expect(after(task('running', { interruptions: 2 }), { t: 'turn_ended_without_result' }).next.interruptions).toBe(0);
  });

  it.each([
    ['verifying', { t: 'gates_failed' }],
    ['merging', { t: 'gates_failed' }],
  ] as const)('%s: %o wakes the lead only when the worker has no passes left', (state, event) => {
    expect(after(task(state), event).effects).toEqual([{ e: 'wake', who: 'task' }]);
    expect(after(task(state, { correctivePasses: MAX_CORRECTIVE_PASSES }), event).effects).toEqual([{ e: 'wake', who: 'lead' }]);
  });

  it('gives a task a clean start after an answer of the owner', () => {
    const stuck = task('needs_owner', { correctivePasses: 2, conflicts: 5, errorCount: 2, nudges: 2, interruptions: 3 });
    expect(after(stuck, { t: 'owner_answered' }).next).toEqual(task('ready'));
  });

  it.each([
    ['ready', []],
    ['running', [{ e: 'interrupt_turn' }]],
    ['verifying', [{ e: 'abort_gates' }]],
    ['review', []],
    ['merging', [{ e: 'abort_gates' }]],
    ['needs_owner', []],
  ] as const)('cancelling in %s stops what runs and keeps the worktree', (state, stops) => {
    expect(after(task(state), { t: 'cancelled' }).effects).toEqual([...stops, { e: 'release_holds' }]);
  });

  it('starts the next step of the pipeline', () => {
    expect(after(task('running'), { t: 'submitted' }).effects).toEqual([{ e: 'run_gates' }]);
    expect(after(task('review'), { t: 'merge_approved' }).effects).toEqual([{ e: 'enqueue_merge' }]);
    expect(after(task('merging'), { t: 'base_moved' }).effects).toEqual([{ e: 'enqueue_merge' }]);
    expect(after(task('merging'), { t: 'base_blocked' }).effects).toEqual([{ e: 'hold', kind: 'base_blocked' }]);
    expect(after(task('merging', { mergeRecorded: true }), { t: 'merged' }).effects).toEqual([
      { e: 'release_holds' },
      { e: 'remove_worktree' },
      { e: 'wake', who: 'lead' },
    ]);
  });

  it('closes a task like a merged one, and wakes the lead only when the owner did it', () => {
    const cleanUp = [{ e: 'release_holds' }, { e: 'remove_worktree' }];
    expect(after(task('verifying'), { t: 'nothing_changed' }).effects).toEqual([{ e: 'wake', who: 'lead' }]);
    expect(after(task('review'), { t: 'closed', by: 'lead' }).effects).toEqual(cleanUp);
    expect(after(task('review'), { t: 'closed', by: 'owner' }).effects).toEqual([...cleanUp, { e: 'wake', who: 'lead' }]);
  });

  const anyTask = fc.record({
    state: fc.constantFrom(...taskStateSchema.options),
    correctivePasses: fc.nat(3),
    conflicts: fc.nat(6),
    errorCount: fc.nat(3),
    nudges: fc.nat(3),
    interruptions: fc.nat(3),
    mergeRecorded: fc.boolean(),
  });
  const anyEvent = fc.constantFrom(...events);

  it('never changes the task it was given, and says nothing but no to an illegal event', async () => {
    await fc.assert(
      fc.property(anyTask, anyEvent, (before, event) => {
        const copy = structuredClone(before);
        const result = transition(Object.freeze(before), event);
        expect(before).toEqual(copy);
        if (!result.ok) expect(result).toEqual({ ok: false, code: 'illegal_transition' });
      }),
    );
  });

  it('keeps its promises in every history', async () => {
    await fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 80 }), history => {
        let current = task('ready');
        for (const event of history) {
          const result = transition(current, event);
          if (!result.ok) continue;
          const { next } = result;
          if (next.state === 'merged') expect(current).toMatchObject({ state: 'merging', mergeRecorded: true });
          if (next.mergeRecorded) expect(['merging', 'merged']).toContain(next.state);
          if (next.state === 'cancelled') expect(current.mergeRecorded).toBe(false);
          expect(next.correctivePasses).toBeLessThanOrEqual(MAX_CORRECTIVE_PASSES);
          expect(next.conflicts).toBeLessThanOrEqual(MAX_CONFLICTS);
          current = next;
        }
      }),
      { numRuns: 500 },
    );
  });

  // Without this, errors, crashes and empty turns taking turns could empty an account overnight.
  it('stops by itself when a worker only fails', async () => {
    const failure = fc.constantFrom<TaskEvent>({ t: 'turn_ended_without_result' }, { t: 'turn_interrupted', asked: false }, { t: 'turn_error', kind: 'process' }, { t: 'turn_error', kind: 'other' });
    await fc.assert(
      fc.property(fc.array(failure, { minLength: 8, maxLength: 8 }), failures => {
        let current = task('ready');
        for (const event of failures) {
          if (current.state === 'needs_owner') return;
          current = after(after(current, { t: 'dispatched' }).next, event).next;
        }
        expect(current.state).toBe('needs_owner');
      }),
    );
  });
});

describe('turnEndEvent', () => {
  const ok = { outcome: 'ok', errorKind: null, asked: false, submitted: false, kind: 'change', stopAsked: false } as const;

  it.each([
    [{}, { t: 'turn_ended_without_result' }],
    [{ submitted: true }, { t: 'submitted' }],
    [{ submitted: true, kind: 'report' }, { t: 'reported' }],
    [{ asked: true, submitted: true, kind: 'report' }, { t: 'asked_lead' }],
    [{ asked: true }, { t: 'asked_lead' }],
    [{ asked: true, submitted: true }, { t: 'asked_lead' }],
    [{ outcome: 'limit', submitted: true }, { t: 'turn_limit' }],
    [{ outcome: 'interrupted', asked: true }, { t: 'turn_interrupted', asked: false }],
    [{ outcome: 'interrupted', stopAsked: true }, { t: 'turn_interrupted', asked: true }],
    [{ outcome: 'ok', stopAsked: true, submitted: true }, { t: 'submitted' }],
    [{ outcome: 'error', errorKind: 'auth' }, { t: 'turn_error', kind: 'auth' }],
    [{ outcome: 'error' }, { t: 'turn_error', kind: 'other' }],
  ] as const)('%o', (end, event) => expect(turnEndEvent({ ...ok, ...end })).toEqual(event));
});
