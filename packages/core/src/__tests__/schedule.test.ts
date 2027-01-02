import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AUTO_MODEL,
  holdKindSchema,
  modelFor,
  QUOTA_STALE_MS,
  QUOTA_STOP_PCT,
  adviserSlots,
  readingApplies,
  DIRECT_ROLE,
  roleChatId,
  roleChatOf,
  waitReasonSchema,
  type AccountState,
  type Candidate,
  type HelperState,
  type Offer,
  type ProjectPlace,
  type QuotaReading,
  type ScheduleResult,
  type SchedulerInput,
  type WaitCode,
} from '@orc/contracts';
import { clockTime, schedule } from '../index.ts';

const MINUTE = 60_000;
const now = 1_800_000_000_000;
const affinity = 30 * MINUTE;

const account = (patch: Partial<AccountState> = {}): AccountState => ({
  alias: 'Codex Work',
  enabled: true,
  signedIn: true,
  canWrite: true,
  running: 0,
  maxParallel: 2,
  blocked: [],
  readings: [],
  budgetBlockedUntil: null,
  limitedUntil: null,
  ...patch,
});
const reading = (usedPct: number | null, resetsAt: number | null, observedAt = now, model: string | null = null): QuotaReading => ({
  label: '5h',
  minutes: 300,
  usedPct,
  resetsAt,
  model,
  observedAt,
  source: 'test',
});
/** Served by account `a` alone, with this model. */
const onA = (model: string | null): Candidate['bindings'] => [{ accountId: 'a', rank: 0, model }];
const task = (id: string, patch: Partial<Candidate> = {}): Candidate => ({
  lane: 'worker',
  isOff: false,
  id,
  projectId: 'p1',
  access: 'write',
  fullAccess: false,
  priority: 0,
  createdAt: 0,
  notBefore: null,
  pausedReason: null,
  boundAccountId: null,
  bindings: onA(null),
  holds: [],
  unmergedDeps: [],
  ...patch,
});
const lead = (patch: Partial<Candidate> = {}): Candidate => task('p1', { lane: 'lead', access: 'read', ...patch });
/** Projects by the worker slots they use. */
const usage = (used: Record<string, number>): SchedulerInput['projects'] =>
  new Map(Object.entries(used).map(([id, workersRunning]) => [id, { turnsLeft: 30, capResetsAt: null, workersRunning }]));
const run = (candidates: Candidate[], patch: Partial<SchedulerInput> = {}): ScheduleResult[] =>
  schedule({
    candidates,
    accounts: new Map([['a', account()]]),
    projects: usage({ p1: 0 }),
    slots: { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 3, inUse: 0 } },
    resourceBlock: null,
    sessionAffinityMs: affinity,
    now,
    ...patch,
  });
const only = (candidate: Candidate, patch: Partial<SchedulerInput> = {}): ScheduleResult => {
  const [result, ...rest] = run([candidate], patch);
  if (!result || rest.length > 0) throw new Error('Expected one result');
  return result;
};
const codes = (result: ScheduleResult | undefined): WaitCode[] | string =>
  result?.kind === 'wait' ? result.reasons.map(r => r.code) : (result?.accountId ?? 'nothing');
const withAccounts = (entries: Record<string, Partial<AccountState>>) => ({
  accounts: new Map(Object.entries(entries).map(([id, patch]) => [id, account({ alias: id, ...patch })])),
});
const both = [
  { accountId: 'b', rank: 1, model: null },
  { accountId: 'a', rank: 0, model: null },
];

describe('order and slots', () => {
  it('runs a ready task on its preferred account', () => {
    expect(only(task('t1', { bindings: both }), withAccounts({ a: {}, b: {} }))).toEqual({ kind: 'run', lane: 'worker', id: 't1', accountId: 'a' });
  });

  it('fills slots by priority, then age, and answers in the order it was asked', () => {
    const candidates = [task('young', { createdAt: 9 }), task('old', { createdAt: 1 }), task('urgent', { priority: 5, createdAt: 10 })];
    const results = run(candidates, { slots: { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 3, inUse: 1 } } });
    expect(results.map(r => [r.id, r.kind])).toEqual([['young', 'wait'], ['old', 'run'], ['urgent', 'run']]);
    // The account takes two, so it is as full as the slots.
    expect(codes(results[0])).toEqual(['account_busy']);
  });

  it('keeps the lead out of the way of workers and the other way round', () => {
    const noWorkerSlots = { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 1, inUse: 4 } };
    expect(run([task('t1'), lead()], { slots: noWorkerSlots }).map(codes)).toEqual([['slots'], 'a']);
    const leadBusy = { lead: { total: 1, inUse: 1, advisers: 0 }, worker: { total: 1, inUse: 0 } };
    expect(run([task('t1'), lead()], { slots: leadBusy }).map(codes)).toEqual(['a', ['slots']]);
  });

  it('never lets workers and the lead take each other a place on a shared account', () => {
    const full = withAccounts({ a: { maxParallel: 1, running: 1 } });
    expect(run([task('t1'), lead()], full).map(codes)).toEqual([['account_busy'], 'a']);
    const free = withAccounts({ a: { maxParallel: 1 } });
    expect(run([task('t1'), lead(), task('t2')], free).map(codes)).toEqual(['a', 'a', ['account_busy']]);
  });

  it('never starts the same work twice in one pass', () => {
    const slots = { lead: { total: 5, inUse: 0, advisers: 0 }, worker: { total: 5, inUse: 0 } };
    const same = task('t1');
    const results = run([same, same, lead(), lead()], { ...withAccounts({ a: { maxParallel: 9 } }), slots });
    expect(results.map(r => r.kind)).toEqual(['run', 'wait', 'run', 'wait']);
  });

  it('refuses to guess about a project it knows nothing of', () => {
    expect(() => run([task('t1')], { projects: new Map() })).toThrow(/p1/);
  });
});

describe('conversations with other roles', () => {
  const adviser = (role: string, patch: Partial<Candidate> = {}): Candidate => {
    const { projectId } = task('', patch);
    return task(roleChatId(projectId, role), { lane: 'role', access: 'read', ...patch });
  };
  const leadSlots = (total: number, inUse = 0, advisers = 0) => ({ slots: { lead: { total, inUse, advisers }, worker: { total: 1, inUse: 0 } } });

  it('take no slot from a worker, and no place on its account', () => {
    const busy = withAccounts({ a: { maxParallel: 1 } });
    expect(run([adviser('designer'), task('t1')], { ...busy, ...leadSlots(1) }).map(codes)).toEqual(['a', 'a']);
    expect(run([adviser('designer')], { ...withAccounts({ a: { maxParallel: 1, running: 1 } }), ...leadSlots(1) }).map(codes)).toEqual(['a']);
  });

  it('come after the Managers, and leave them the last slot when there are several', () => {
    expect(run([adviser('designer'), lead()], leadSlots(1)).map(codes)).toEqual([['slots'], 'a']);
    expect(run([adviser('designer'), adviser('tester')], leadSlots(2)).map(codes)).toEqual(['a', ['slots']]);
    expect(run([adviser('tester'), lead()], leadSlots(2, 1, 1)).map(codes)).toEqual([['slots'], 'a']);
    expect(run([adviser('tester')], leadSlots(1, 1, 0)).map(codes)).toEqual([['slots']]);
    // With one project there is no other Manager to blame.
    expect(run([lead()], leadSlots(1, 1, 1))).toMatchObject([{ reasons: [{ text: 'Managers of other projects or other roles are at work' }] }]);
  });

  it('are several at once in one project, but each role only once', () => {
    expect(run([adviser('designer'), adviser('tester'), adviser('tester')], leadSlots(4)).map(codes)).toEqual(['a', 'a', ['slots']]);
  });

  it('wait for nothing that holds tasks, but for their own pause', () => {
    const holds = [{ id: 'h', kind: 'owner_testing' as const, reason: '', expiresAt: null }];
    expect(codes(only(adviser('designer', { holds })))).toBe('a');
    expect(codes(only(adviser('designer', { pausedReason: 'Stopped by you' })))).toEqual(['lead_paused']);
  });

  it('get a turn of the hour before the workers do', () => {
    const projects = new Map([['p1', { turnsLeft: 1, capResetsAt: null, workersRunning: 0 }]]);
    expect(run([task('t1'), adviser('designer')], { projects }).map(codes)).toEqual([['turn_cap'], 'a']);
  });

  it('start nothing while the owner has the role switched off, and its tasks neither', () => {
    expect(run([adviser('designer', { isOff: true }), task('t1', { isOff: true })]).map(codes)).toEqual([['role_off'], ['role_off']]);
  });

  it('are found again by their id', () => expect(roleChatOf(roleChatId('p-1', 'front-end'))).toEqual({ projectId: 'p-1', role: 'front-end' }));
});

describe('an agent that works without the team', () => {
  const direct = (patch: Partial<Candidate> = {}): Candidate => task(roleChatId('p1', DIRECT_ROLE), { lane: 'direct', ...patch });

  it('has the place of a Manager, also the last one', () => {
    const slots = { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 1, inUse: 0 } };
    expect(run([direct(), task('t1')], { slots }).map(codes)).toEqual(['a', 'a']);
    expect(run([direct()], { slots: { ...slots, lead: { total: 1, inUse: 1, advisers: 0 } } }).map(codes)).toEqual([['slots']]);
  });

  it('is not held up by the cap on turns, and takes none from the team', () => {
    const projects = (turnsLeft: number) => ({ projects: new Map([['p1', { turnsLeft, capResetsAt: null, workersRunning: 0 }]]) });
    expect(run([direct()], projects(0)).map(codes)).toEqual(['a']);
    expect(run([direct(), task('t1')], projects(1)).map(codes)).toEqual(['a', 'a']);
  });
});

describe('sharing between projects', () => {
  const roomy = withAccounts({ a: { maxParallel: 9 } });
  const of = (projectId: string, count: number, patch: Partial<Candidate> = {}) =>
    Array.from({ length: count }, (_, i) => task(`${projectId}-${i}`, { projectId, createdAt: i, ...patch }));
  const started = (results: ScheduleResult[]) => results.flatMap(result => (result.kind === 'run' ? [result.id] : []));
  const slots = (free: number) => ({ slots: { lead: { total: 2, inUse: 0, advisers: 0 }, worker: { total: free, inUse: 0 } } });

  it('gives a free slot to the project that uses the fewest, whatever the priorities', () => {
    const candidates = [...of('p1', 2, { priority: 50 }), ...of('p2', 2)];
    expect(started(run(candidates, { ...roomy, ...slots(1), projects: usage({ p1: 1, p2: 0 }) }))).toEqual(['p2-0']);
    expect(started(run(candidates, { ...roomy, ...slots(1), projects: usage({ p1: 1, p2: 1 }) }))).toEqual(['p1-0']);
  });

  it('counts what it has just started itself', () => {
    const candidates = [...of('p1', 5, { priority: 50 }), ...of('p2', 5), ...of('p3', 5)];
    expect(started(run(candidates, { ...roomy, ...slots(3), projects: usage({ p1: 0, p2: 0, p3: 0 }) }))).toEqual(['p1-0', 'p2-0', 'p3-0']);
    expect(started(run(candidates, { ...roomy, ...slots(3), projects: usage({ p1: 3, p2: 0, p3: 1 }) }))).toEqual(['p2-0', 'p2-1', 'p3-0']);
  });

  it('shares the places on one account in the same way', () => {
    const candidates = [...of('p1', 3, { priority: 50 }), ...of('p2', 3)];
    const results = run(candidates, { ...withAccounts({ a: { maxParallel: 2 } }), ...slots(3), projects: usage({ p1: 0, p2: 0 }) });
    expect(started(results)).toEqual(['p1-0', 'p2-0']);
  });

  it('decides between projects with equal use by who has waited longer, not by priority', () => {
    const even = { ...roomy, ...slots(1), projects: usage({ p1: 1, p2: 1 }) };
    const urgent = task('p1-new', { projectId: 'p1', priority: 100, createdAt: 8 });
    const waiting = task('p2-old', { projectId: 'p2', priority: -100, createdAt: 5 });
    expect(started(run([urgent, waiting], even))).toEqual(['p2-old']);
    // Inside a project priority goes first, so what counts is the task it would start next.
    const leftOver = task('p1-low', { projectId: 'p1', createdAt: 1 });
    expect(started(run([urgent, leftOver, waiting], even))).toEqual(['p2-old']);
    // One that can't start hasn't waited for a slot.
    const held = task('p1-held', { projectId: 'p1', priority: 200, createdAt: 0, holds: [{ id: 'h', kind: 'owner_paused', reason: '', expiresAt: null }] });
    expect(started(run([urgent, held, waiting], even))).toEqual(['p2-old']);
  });

  it('lets projects that waited equally long take turns within a pass', () => {
    const candidates = [...of('p1', 3, { createdAt: 0 }), ...of('p2', 3, { createdAt: 0 })];
    expect(started(run(candidates, { ...roomy, ...slots(2), projects: usage({ p1: 0, p2: 1 }) }))).toEqual(['p1-0', 'p2-0']);
  });

  it('does not keep a slot free for a project that cannot use it', () => {
    const paused = of('p2', 3, { holds: [{ id: 'h', kind: 'owner_paused', reason: '', expiresAt: null }] });
    expect(started(run([...paused, ...of('p1', 3)], { ...roomy, ...slots(3), projects: usage({ p1: 0, p2: 0 }) }))).toEqual(['p1-0', 'p1-1', 'p1-2']);
  });

  it('lets the leads of several projects work, up to their own slots', () => {
    const leads = ['p1', 'p2', 'p3'].map((id, i) => lead({ id, projectId: id, createdAt: 9 - i }));
    const results = run(leads, { ...slots(0), projects: usage({ p1: 0, p2: 0, p3: 0 }) });
    expect(results.map(codes)).toEqual([['slots'], 'a', 'a']);
    expect(results[0]).toMatchObject({ reasons: [{ text: 'Managers of other projects are at work' }] });
  });

  // Many passes with a project that always has more, and more urgent, work than fits.
  it('never starves the project beside a busy one', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 2, max: 4 }), fc.array(fc.nat(3), { minLength: 20, maxLength: 20 }), (total, ends) => {
        const running: string[] = [];
        let next = 0;
        let served = 0;
        for (const end of ends) {
          // One worker finishes, whichever it is.
          if (running.length === total) running.splice(end % total, 1);
          const candidates = [
            ...Array.from({ length: 5 }, () => task(`p1-${next++}`, { projectId: 'p1', priority: 100 })),
            task(`p2-${next++}`, { projectId: 'p2', priority: -100, createdAt: 99 }),
          ];
          const used = (id: string) => running.filter(project => project === id).length;
          const results = run(candidates, {
            ...roomy,
            slots: { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total, inUse: running.length } },
            projects: usage({ p1: used('p1'), p2: used('p2') }),
          });
          const projects = started(results).map(id => id.slice(0, 2));
          running.push(...projects);
          served += projects.filter(id => id === 'p2').length;
          expect(running).toHaveLength(total);
          expect(used('p2')).toBeGreaterThan(0);
        }
        expect(served).toBeGreaterThan(0);
      }),
    );
  });

  // With a single place the use is equal at every free moment, so only the waiting time can decide.
  it.each([
    ['one slot', 1, 9],
    ['one place on a shared account', 3, 1],
  ])('never starves a project when they share %s', async (_, total, maxParallel) => {
    const arrival = fc.record({ p1: fc.array(fc.integer({ min: -5, max: 100 }), { minLength: 1, maxLength: 3 }), p2: fc.boolean() });
    await fc.assert(
      fc.property(fc.array(arrival, { minLength: 30, maxLength: 30 }), arrivals => {
        // Work that p1 always has something more urgent than.
        let ready = [task('p1-left', { projectId: 'p1', priority: -100, createdAt: 0 })];
        let clock = 0;
        arrivals.forEach(({ p1, p2 }, pass) => {
          ready.push(...p1.map(priority => task(`p1-${++clock}`, { projectId: 'p1', priority, createdAt: clock })));
          // The first one comes early enough to be judged.
          if (p2 || pass === 0) ready.push(task(`p2-${++clock}`, { projectId: 'p2', priority: -100, createdAt: clock }));
          const [first, ...rest] = started(run(ready, { ...withAccounts({ a: { maxParallel } }), ...slots(total), projects: usage({ p1: 0, p2: 0 }) }));
          expect(rest).toEqual([]);
          const start = ready.find(candidate => candidate.id === first);
          const waiting = ready.filter(candidate => candidate.projectId === 'p2');
          // Whoever goes before p2 was there before it, so p2 waits for a limited number of tasks.
          if (start?.projectId === 'p1') for (const candidate of waiting) expect(start.createdAt).toBeLessThan(candidate.createdAt);
          ready = ready.filter(candidate => candidate !== start);
        });
        expect(ready.some(candidate => candidate.projectId === 'p2' && candidate.createdAt <= 4)).toBe(false);
      }),
    );
  });
});

describe('reasons in the work itself', () => {
  it('names every hold, and ignores one that has expired', () => {
    const holds: Candidate['holds'] = [
      { id: 'h1', kind: 'owner_testing', reason: 'Testing the checkout', expiresAt: now + 5 },
      { id: 'h2', kind: 'lead_question', reason: '', expiresAt: null },
      { id: 'h3', kind: 'owner_paused', reason: 'Over', expiresAt: now },
    ];
    expect(only(task('t1', { holds }))).toEqual({
      kind: 'wait',
      lane: 'worker',
      id: 't1',
      reasons: [
        { code: 'held', text: 'Testing the checkout', until: now + 5, holdId: 'h1' },
        { code: 'held', text: "Waits for the Manager's answer", until: null, holdId: 'h2' },
      ],
      until: now + 5,
    });
  });

  it('never holds the lead', () => {
    const holds: Candidate['holds'] = [{ id: 'h1', kind: 'owner_testing', reason: 'x', expiresAt: now + 5 }];
    expect(codes(only(lead({ holds })))).toBe('a');
  });

  it('tells a cancelled dependency from an open one', () => {
    const unmergedDeps: Candidate['unmergedDeps'] = [
      { id: 'd1', title: 'Schema', state: 'review' },
      { id: 'd2', title: 'Login', state: 'cancelled' },
    ];
    const result = only(task('t1', { unmergedDeps }));
    expect(result).toMatchObject({
      reasons: [
        { code: 'dependency_cancelled', taskIds: ['d2'], text: 'Depends on "Login", which was cancelled' },
        { code: 'dependency', taskIds: ['d1'], text: 'Waits for "Schema"' },
      ],
      until: null,
    });
  });

  it('never starts what is in the backlog, and says so where something waits for it', () => {
    expect(only(task('t1', { backlog: true, priority: 100, unmergedDeps: [{ id: 'd1', title: 'Schema', state: 'review' }] }))).toMatchObject({ reasons: [{ code: 'backlog' }], until: null });
    expect(only(task('t2', { unmergedDeps: [{ id: 't1', title: 'Later', state: 'ready', backlog: true }] }))).toMatchObject({ reasons: [{ text: 'Waits for "Later" (in the backlog)' }] });
  });

  it.each(['backoff', 'batching'] as const)('waits for %s, also as the lead', why => {
    expect(only(lead({ notBefore: { at: now + 9, why } }))).toMatchObject({ reasons: [{ code: why, until: now + 9 }], until: now + 9 });
    expect(codes(only(lead({ notBefore: { at: now, why } })))).toBe('a');
  });

  it('shows why the lead was paused', () => {
    expect(only(lead({ pausedReason: 'Stopped by you' }))).toMatchObject({ reasons: [{ code: 'lead_paused', text: 'Stopped by you' }] });
  });

  it('says that nobody serves the role', () => {
    expect(codes(only(task('t1', { bindings: [] })))).toEqual(['no_binding']);
    expect(codes(only(task('t1', { bindings: [{ accountId: 'removed', rank: 0, model: null }] })))).toEqual(['no_binding']);
  });
});

describe('accounts', () => {
  const reset = now + 90 * MINUTE;

  it.each<[string, Partial<AccountState>, WaitCode, number | null]>([
    ['disabled', { enabled: false, signedIn: false }, 'account_disabled', null],
    ['signed out', { signedIn: false }, 'signed_out', null],
    ['no sandbox', { canWrite: false }, 'sandbox', null],
    ['failed starts', { blocked: [{ model: null, reason: 'No program' }] }, 'start_failures', null],
    ['budget', { budgetBlockedUntil: reset }, 'budget', reset],
    ['limit', { limitedUntil: reset }, 'limit', reset],
    ['quota', { readings: [reading(97, reset)] }, 'quota', reset],
    ['busy', { running: 2 }, 'account_busy', null],
  ])('waits: %s', (_, patch, code, until) => {
    expect(only(task('t1'), withAccounts({ a: patch }))).toMatchObject({ reasons: [{ code, accountId: 'a' }], until });
  });

  it('says it the way the owner reads it', () => {
    const result = only(task('t1'), { accounts: new Map([['a', account({ readings: [reading(97.6, reset)] })]]) });
    expect(result).toMatchObject({ reasons: [{ text: `Codex Work at 97%, resets ${clockTime(reset, now)}` }] });
  });

  it.each<[string, Partial<AccountState>]>([
    ['a limit that is over', { limitedUntil: now }],
    ['a budget that starts again', { budgetBlockedUntil: now }],
    ['just below the stop', { readings: [reading(96.9, reset)] }],
    ['an unknown reading', { readings: [reading(null, reset)] }],
    ['a window that has reset', { readings: [reading(100, now)] }],
    ['a stale reading without a reset time', { readings: [reading(100, null, now - QUOTA_STALE_MS - 1)] }],
  ])('runs: %s', (_, patch) => expect(codes(only(task('t1'), withAccounts({ a: patch })))).toBe('a'));

  it('counts a window for one model only for that model', () => {
    const opusFull = withAccounts({ a: { readings: [reading(99, reset, now, 'opus'), reading(10, reset)] } });
    const withModel = (model: string | null) => only(task('t1', { bindings: onA(model) }), opusFull);
    expect(codes(withModel('claude-sonnet-5'))).toBe('a');
    expect(withModel('Claude-Opus-5')).toMatchObject({ reasons: [{ code: 'quota', text: `a at 99% for opus, resets ${clockTime(reset, now)}` }] });
    // Nobody knows which model the provider takes.
    expect(codes(withModel(null))).toEqual(['quota']);
    // The lead's own model counts for the lead.
    expect(run([lead({ bindings: onA('opus') }), task('t1', { bindings: onA('sonnet') })], opusFull).map(codes)).toEqual([['quota'], 'a']);
  });

  it('counts failed starts only for their model, and says what to do', () => {
    const blockedOn = (model: string | null) => withAccounts({ a: { blocked: [{ model, reason: 'Program\nnot found.' }] }, b: {} });
    const start = (model: string | null, blocked: string | null) => only(task('t1', { bindings: onA(model) }), blockedOn(blocked));
    expect(codes(start('claude-opus-5', 'Claude-Opus-5'))).toEqual(['start_failures']);
    expect(codes(start('sonnet', 'opus'))).toBe('a');
    expect(codes(start(null, null))).toEqual(['start_failures']);
    // The provider's default says nothing about a model that was picked.
    expect(codes(start('sonnet', null))).toBe('a');
    // The default may be the one that fails.
    expect(codes(start(null, 'opus'))).toEqual(['start_failures']);
    expect(start('opus', 'opus')).toMatchObject({
      reasons: [{ text: 'Work with opus on a failed to start 3 times: Program not found. Check the account to try again', until: null }],
      until: null,
    });
    // Another account of the role can go on, and an open session doesn't wait for this one.
    expect(codes(only(task('t1', { bindings: both, boundAccountId: 'a' }), blockedOn(null)))).toBe('b');
  });

  it('lets a task on Auto start while only the window of another model family is full', () => {
    const models = [{ id: 'opus' }, { id: 'haiku' }];
    const opusFull = withAccounts({ a: { readings: [reading(99, reset, now, 'opus')] } });
    const onAuto = (taskModel: string | null) => codes(only(task('t1', { bindings: onA(modelFor(AUTO_MODEL, taskModel, models)) }), opusFull));
    expect(onAuto('haiku')).toBe('a');
    expect(onAuto('opus')).toEqual(['quota']);
    // Nobody chose, so the provider may take the one that is used up.
    expect(onAuto(null)).toEqual(['quota']);
  });

  it('judges each account of a role by the model it has there', () => {
    const bindings = [{ accountId: 'claude', rank: 0, model: 'opus' }, { accountId: 'codex', rank: 1, model: 'gpt-5-codex' }];
    const start = (claude: Partial<AccountState>, codex: Partial<AccountState> = {}) => only(task('t1', { bindings }), withAccounts({ claude, codex }));
    const opusFull = { readings: [reading(99, reset, now, 'opus')] };
    const codexFull = { readings: [reading(99, reset, now, 'codex')] };
    expect(codes(start({}))).toBe('claude');
    expect(codes(start(opusFull))).toBe('codex');
    expect(start(opusFull, codexFull)).toMatchObject({ reasons: [{ code: 'quota', accountId: 'claude' }, { code: 'quota', accountId: 'codex' }] });
    // The other account's model never counts.
    expect(codes(start(codexFull))).toBe('claude');
    const blockedOn = (model: string) => ({ blocked: [{ model, reason: 'Unknown model' }] });
    expect(codes(start(blockedOn('opus')))).toBe('codex');
    expect(codes(start(blockedOn('gpt-5-codex')))).toBe('claude');
    expect(codes(start(blockedOn('opus'), blockedOn('gpt-5-codex')))).toEqual(['start_failures', 'start_failures']);
  });

  it('believes an old reading until its window resets', () => {
    expect(codes(only(task('t1'), withAccounts({ a: { readings: [reading(100, reset, 0)] } })))).toEqual(['quota']);
  });

  it('looks again when a reading without a reset time goes stale', () => {
    const at = { a: { readings: [reading(100, null, now - 5)] } };
    const result = only(task('t1'), withAccounts(at));
    expect(result).toMatchObject({ reasons: [{ code: 'quota' }], until: now - 5 + QUOTA_STALE_MS + 1 });
    expect(codes(only(task('t1'), { ...withAccounts(at), now: result.kind === 'wait' ? (result.until ?? 0) : 0 }))).toBe('a');
  });

  it('waits for the last of several full windows', () => {
    const readings = [reading(99, now + 5), reading(98, reset), reading(100, now + 9)];
    expect(only(task('t1'), withAccounts({ a: { readings } }))).toMatchObject({ reasons: [{ code: 'quota', until: reset }], until: reset });
  });

  it('lets a read role, or a project with full access, do without the sandbox', () => {
    const noSandbox = withAccounts({ a: { canWrite: false } });
    expect(codes(only(lead(), noSandbox))).toBe('a');
    expect(codes(only(task('t1', { fullAccess: true }), noSandbox))).toBe('a');
  });

  it('gives each account its own reason and time', () => {
    const result = only(task('t1', { bindings: both }), withAccounts({ a: { signedIn: false }, b: { limitedUntil: reset } }));
    expect(result).toMatchObject({
      reasons: [
        { code: 'signed_out', accountId: 'a', until: null },
        { code: 'limit', accountId: 'b', until: reset },
      ],
      until: reset,
    });
  });

  it('gives one reason per account: the one that ends last', () => {
    const patch = { limitedUntil: now + 5, readings: [reading(100, reset)], running: 2 };
    expect(only(task('t1'), withAccounts({ a: patch }))).toMatchObject({ reasons: [{ code: 'quota', until: reset }], until: reset });
  });
});

describe('session affinity', () => {
  const bound = task('t1', { bindings: both, boundAccountId: 'a' });
  const open = (patch: Partial<AccountState>, options: Partial<SchedulerInput> = {}) => codes(only(bound, { ...withAccounts({ a: patch, b: {} }), ...options }));

  it('stays with its conversation although a preferred account is free', () => {
    expect(codes(only({ ...bound, boundAccountId: 'b' }, withAccounts({ a: {}, b: {} })))).toBe('b');
  });

  it('waits while its account is busy or back soon', () => {
    expect(open({ running: 2 })).toEqual(['account_busy']);
    expect(open({ limitedUntil: now + affinity })).toEqual(['limit']);
    expect(open({ readings: [reading(99, now + affinity)] })).toEqual(['quota']);
    expect(open({ limitedUntil: now + 5, running: 2 })).toEqual(['limit']);
  });

  it('moves when its account is out for longer, or for nobody knows how long', () => {
    expect(open({ limitedUntil: now + affinity + 1 })).toBe('b');
    expect(open({ limitedUntil: now + 5, readings: [reading(99, now + affinity + 1)] })).toBe('b');
    expect(open({ readings: [reading(99, null, now - QUOTA_STALE_MS + 5)] })).toBe('b');
    expect(open({ enabled: false })).toBe('b');
    expect(open({ signedIn: false })).toBe('b');
    expect(open({ canWrite: false })).toBe('b');
    expect(open({ limitedUntil: now + 5 }, { sessionAffinityMs: 0 })).toBe('b');
  });

  it('leaves an account that no longer serves the role', () => {
    expect(codes(only({ ...bound, bindings: [{ accountId: 'b', rank: 0, model: null }] }, withAccounts({ a: {}, b: {} })))).toBe('b');
  });
});

describe('caps', () => {
  it('spends the last turn of the hour on the lead', () => {
    const projects = new Map([['p1', { turnsLeft: 1, capResetsAt: now + 7, workersRunning: 0 }]]);
    const [worker, first] = run([task('t1'), lead()], { projects });
    expect(codes(first)).toBe('a');
    expect(worker).toMatchObject({ reasons: [{ code: 'turn_cap', until: now + 7 }], until: now + 7 });
  });

  it('starts nothing on a full machine, and still says what else is wrong', () => {
    const resourceBlock = { code: 'resources', text: 'Low disk', until: null } as const;
    expect(codes(only(lead(), { resourceBlock }))).toEqual(['resources']);
    expect(codes(only(task('t1'), { resourceBlock, ...withAccounts({ a: { signedIn: false } }) }))).toEqual(['resources', 'signed_out']);
  });
});

// Properties --------------------------------------------------------------

const accountIds = ['a', 'b', 'c', 'd'];
const projectIds = ['p1', 'p2', 'p3'];
/** As many helpers as named, each with what it lends. All have account `a`. */
const helper = (name: string, offer: Partial<Offer> = {}, accounts: HelperState['accounts'] = new Map([['a', account({ maxParallel: 99 })]])): HelperState => ({
  name,
  offer: { mode: 'custom', reports: true, roles: ['coder', 'tester'], slots: 2, full: false, foreign: false, free: 2, lendsToOthers: false, ...offer },
  accounts,
});
const lent = (helpers: Record<string, HelperState>, patch: Partial<SchedulerInput> = {}): Partial<SchedulerInput> => ({
  accounts: new Map([['a', account({ maxParallel: 99 })]]),
  projects: new Map([['p1', { turnsLeft: 99, capResetsAt: null, workersRunning: 0, helpers: Object.keys(helpers) }]]),
  slots: { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 1, inUse: 0 } },
  machines: new Map(Object.entries(helpers)),
  ...patch,
});
const change = (id: string, patch: Partial<Candidate> = {}): Candidate => task(id, { kind: 'change', role: 'coder', ...patch });
const report = (id: string, patch: Partial<Candidate> = {}): Candidate => task(id, { kind: 'report', role: 'researcher', access: 'read', ...patch });
/** Where each runs. */
const places = (results: ScheduleResult[]): (string | WaitCode[])[] => results.map(result => (result.kind === 'run' ? (result.machineId ?? 'here') : result.reasons.map(r => r.code)));
const ROOM = { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 5, inUse: 0 } };
const FULL = { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 1, inUse: 1 } };

describe('helpers', () => {
  it('spreads the work over this computer and every helper, each with its kinds of work', () => {
    const helpers = {
      mac: helper('Mac', { reports: false, roles: ['coder'], free: 2 }),
      mini: helper('Mini', { reports: true, roles: [], free: 3 }),
      old: helper('Old', { reports: false, roles: ['tester'], free: 1 }),
      checks: helper('Checks', { mode: 'checks', free: 5 }),
    };
    const many = (make: typeof change, name: string, count: number, patch: Partial<Candidate> = {}) => Array.from({ length: count }, (_, i) => make(`${name}${i}`, { createdAt: i + 1, ...patch }));
    const candidates = [task('first', { createdAt: 0, kind: 'change', role: 'coder' }), ...many(change, 'c', 3), ...many(report, 'r', 4), ...many(change, 't', 2, { role: 'tester' }), ...many(change, 'd', 1, { role: 'designer' })];
    const results = run(candidates, lent(helpers));
    expect(places(results)).toEqual(['mac', 'here', 'mac', ['slots'], 'mini', 'mini', 'mini', ['slots'], 'old', ['slots'], ['slots']]);
    expect(results[1]).not.toHaveProperty('machineId');
    expect(results[0]).toEqual({ kind: 'run', lane: 'worker', id: 'first', accountId: 'a', machineId: 'mac' });
  });

  it('gives work to the helper with the most room', () => {
    const helpers = { x: helper('X', { free: 1 }), y: helper('Y', { free: 3 }), z: helper('Z', { free: 2 }) };
    expect(places(run([0, 1, 2, 3, 4, 5, 6].map(i => report(`r${i}`, { createdAt: i })), lent(helpers, { slots: FULL })))).toEqual(['y', 'y', 'z', 'x', 'y', 'z', ['slots']]);
  });

  it('keeps an account to its number of turns on all computers together', () => {
    const accounts = new Map([['a', account({ maxParallel: 2, running: 1 })]]);
    const input = lent({ mac: helper('Mac', {}, accounts) }, { accounts, slots: FULL });
    expect(places(run([report('r1'), report('r2')], input))).toEqual(['mac', ['account_busy']]);
  });

  it.each([
    ['only for work it was asked for', report('t'), { reports: false }, {}],
    ['not for a project without a sandbox', change('t', { fullAccess: true }), {}, {}],
    ['not for a project that is not shared', report('t'), {}, { projects: usage({ p1: 0 }) }],
    ['not for a task whose folder is here', task('t'), {}, {}],
    ['not for a task with a conversation here', report('t', { boundAccountId: 'a' }), {}, {}],
    ['never for a Manager', lead({ kind: 'report' }), {}, { slots: { ...FULL, lead: { total: 1, inUse: 1, advisers: 0 } } }],
  ] as const)('is there %s', (_, candidate, offer, patch) => {
    expect(places([only(candidate, lent({ mac: helper('Mac', offer) }, { slots: FULL, ...patch }))])).toEqual([['slots']]);
  });

  it('takes an agent without a sandbox only when that is lent too', () => {
    const input = lent({ mac: helper('Mac'), full: helper('Full', { full: true, free: 1 }) }, { slots: FULL });
    expect(places([only(change('t', { fullAccess: true }), input)])).toEqual(['full']);
  });

  it('still uses helpers while this computer is short of disk or memory', () => {
    const low = { code: 'resources' as const, text: 'Low disk', until: null };
    expect(places(run([report('r'), lead()], lent({ mac: helper('Mac') }, { resourceBlock: low })))).toEqual(['mac', ['resources']]);
  });

  it('continues a task where its conversation is, and says what is in the way there', () => {
    const there = change('t', { machineId: 'mac', makers: ['mac'], boundAccountId: 'a' });
    const waits = (helpers: Record<string, HelperState>) => {
      const result = only(there, lent(helpers));
      return result.kind === 'wait' ? result.reasons : result.machineId;
    };
    const idle = { mini: helper('Mini', { foreign: true }) };
    expect(waits({ mac: helper('Mac', { free: 1 }), ...idle })).toBe('mac');
    expect(waits(idle)).toMatchObject([{ code: 'machine_offline', machineId: 'mac' }]);
    expect(waits({ mac: helper('Mac', { mode: 'checks' }), ...idle })).toMatchObject([{ code: 'machine_offline', machineId: 'mac', text: 'Waits for Mac: it takes only checks' }]);
    expect(waits({ mac: helper('Mac', { free: 0 }), ...idle })).toMatchObject([{ code: 'slots', machineId: 'mac', text: 'Mac is busy' }]);
    for (const accounts of [new Map(), new Map([['a', account({ signedIn: false })]])]) {
      expect(waits({ mac: helper('Mac', {}, accounts), ...idle })).toEqual([{ code: 'machine_account', text: 'No account of this role is signed in on Mac', until: null, machineId: 'mac' }]);
    }
    expect(waits({ mac: helper('Mac', {}, new Map([['a', account({ limitedUntil: now + MINUTE })]])) })).toMatchObject([{ code: 'limit', machineId: 'mac', accountId: 'a' }]);
  });

  it('never runs unapproved commits of a helper here, and on another helper only with its leave', () => {
    const lost = change('t', { makers: ['gone'] });
    const mac = helper('Mac');
    expect(only(lost, lent({ mac }))).toMatchObject({ kind: 'wait', reasons: [{ code: 'machine_lost', machineId: 'gone' }], until: null });
    expect(only(lost)).toMatchObject({ kind: 'wait', reasons: [{ code: 'machine_lost' }] });
    expect(places([only(lost, lent({ mac, mini: helper('Mini', { foreign: true, free: 1 }) }))])).toEqual(['mini']);
    expect(places([only(change('t', { makers: ['mac'] }), lent({ mac }))])).toEqual(['mac']);
    expect(places([only(change('t', { makers: ['mac', 'gone'] }), lent({ mac }))])).toEqual([['machine_lost']]);
    // Once the owner has taken it over, it is like any other.
    expect(places([only(change('t'), lent({ mac }, { slots: ROOM }))])).toEqual(['here']);
  });

  it('looks again when the first computer may be free, and shows what is in the way here', () => {
    const limited = (minutes: number) => new Map([['a', account({ limitedUntil: now + minutes * MINUTE })]]);
    const result = only(report('r'), lent({ mac: helper('Mac', {}, limited(5)) }, { accounts: limited(20) }));
    expect(result).toMatchObject({ kind: 'wait', reasons: [{ code: 'limit', until: now + 20 * MINUTE }], until: now + 5 * MINUTE });
  });

  it('starts nothing at all in a project that moves to another main', () => {
    const block = { code: 'handover' as const, text: 'Moving', until: null };
    const projects = new Map([['p1', { turnsLeft: 9, capResetsAt: null, workersRunning: 0, helpers: ['mac'], block }]]);
    const results = run([lead(), report('r'), task('t', { isOff: true }), task('other', { projectId: 'p2' })], lent({ mac: helper('Mac') }, { projects: new Map([...projects, ...usage({ p2: 0 })]) }));
    expect(places(results)).toEqual([['handover'], ['handover'], ['handover'], 'here']);
  });
});

describe('where a task was chosen to run', () => {
  const two = { mac: helper('MBP'), mini: helper('Mini') };
  /** Of a project with this choice. */
  const chosen = (runsOn: ProjectPlace, helpers: Record<string, HelperState> = two, patch: Partial<SchedulerInput> = {}): Partial<SchedulerInput> => {
    const input = lent(helpers, { slots: ROOM, ...patch });
    return { ...input, projects: new Map([['p1', { ...input.projects!.get('p1')!, helpers: ['mac', 'mini'], runsOn }]]) };
  };
  const textOf = (candidate: Candidate, patch: Partial<SchedulerInput>) => {
    const result = only(candidate, patch);
    return result.kind === 'wait' ? result.reasons.map(({ text }) => text) : result;
  };

  it('is by itself the computer with the most free slots, and of equals this one', () => {
    const three = Array.from({ length: 7 }, (_, i) => change(`t${i}`, { createdAt: i }));
    const slots = { ...ROOM, worker: { total: 3, inUse: 1 } };
    expect(places(run(three, lent({ mac: helper('Mac', { free: 3 }), mini: helper('Mini', { free: 1 }) }, { slots })))).toEqual(['mac', 'here', 'mac', 'here', 'mac', 'mini', ['slots']]);
  });

  it('goes on to the next one when the freest has no account for it', () => {
    expect(places([only(change('t'), lent({ mac: helper('Mac', { free: 8 }, new Map()) }))])).toEqual(['here']);
  });

  it('keeps a project on this computer, or off it, however many slots are free elsewhere', () => {
    const tasks = Array.from({ length: 5 }, (_, i) => change(`t${i}`, { createdAt: i }));
    expect(places(run(tasks, chosen('here', two, { slots: FULL })))).toEqual(Array(5).fill(['slots']));
    expect(places(run(tasks, chosen('helpers')))).toEqual(['mac', 'mini', 'mac', 'mini', ['slots']]);
    // That is about tasks. Who plans and talks stays here.
    expect(places(run([lead(), task('chat', { lane: 'role' })], chosen('helpers', two, { slots: { ...ROOM, lead: { total: 4, inUse: 0, advisers: 0 } } })))).toEqual(['here', 'here']);
  });

  it('counts for one task before the choice of its project, in both directions', () => {
    expect(places([only(change('t', { runsOn: 'here' }), chosen('helpers'))])).toEqual(['here']);
    expect(places([only(change('t', { runsOn: 'mini' }), chosen('here'))])).toEqual(['mini']);
    expect(places([only(change('t', { runsOn: 'mini' }), lent({ ...two, mac: helper('MBP', { free: 7 }) }, { slots: ROOM }))])).toEqual(['mini']);
  });

  it('is waited for, by its name and with what is in the way, while others are free', () => {
    const coder = { runsOn: 'mac', roleTitle: 'Full-Stack Developer' };
    const waits = (offer: Partial<Offer>, patch: Partial<Candidate> = {}) => textOf(change('t', { ...coder, ...patch }), chosen('auto', { ...two, mac: helper('MBP', offer) }));
    expect(waits({ free: 0 })).toEqual(['Waits for MBP: it is busy']);
    expect(waits({ roles: [] })).toEqual(['Waits for MBP: it takes no changes by Full-Stack Developer']);
    expect(waits({ reports: false }, { kind: 'report' })).toEqual(['Waits for MBP: it takes no reports']);
    expect(waits({}, { fullAccess: true })).toEqual(['Waits for MBP: it takes no work with full access']);
    const gone = (why: 'offline' | 'version' | 'checks' | 'off') => only(change('t', coder), chosen('auto', { mini: two.mini }, { away: new Map([['mac', { name: 'MBP', why }]]) }));
    expect(gone('offline')).toMatchObject({ kind: 'wait', until: null, reasons: [{ code: 'machine_choice', machineId: 'mac', text: 'Waits for MBP: it is not connected' }] });
    expect(['version', 'checks', 'off'].map(why => (gone(why as 'off') as { reasons: { text: string }[] }).reasons[0]!.text)).toEqual([
      'Waits for MBP: it has another version of MINION',
      'Waits for MBP: it takes only checks',
      'Waits for MBP: it takes no work now',
    ]);
  });

  it('says of a project that runs only on helpers what is wrong with each, and when it has none', () => {
    const away = new Map([['mini', { name: 'Mini', why: 'offline' as const }]]);
    expect(textOf(change('t'), chosen('helpers', { mac: helper('MBP', { free: 0 }) }, { away }))).toEqual(['Waits for a linked computer: MBP is busy, Mini is not connected']);
    const none = { slots: ROOM, projects: new Map([['p1', { turnsLeft: 9, capResetsAt: null, workersRunning: 0, runsOn: 'helpers' as const }]]) };
    expect(only(change('t'), none)).toMatchObject({ reasons: [{ code: 'machine_choice', text: expect.stringContaining('The project settings say where agents work') }] });
    const one = { ...none, away, projects: new Map([['p1', { ...none.projects.get('p1')!, helpers: ['mini'] }]]) };
    expect(textOf(change('t'), one)).toEqual(['Waits for Mini: it is not connected']);
  });

  it('moves no work that has begun somewhere', () => {
    // Its folder is here, or its conversation.
    expect(places(run([task('folder'), report('chat', { boundAccountId: 'a' })], chosen('helpers')))).toEqual(['here', 'here']);
    expect(places([only(change('t', { machineId: 'mac', makers: ['mac'], boundAccountId: 'a' }), chosen('here'))])).toEqual(['mac']);
    expect(places([only(change('t', { makers: ['mac'] }), chosen('here'))])).toEqual(['mac']);
  });

  it('never runs unapproved commits here or on a third computer, whatever was chosen', () => {
    const foreign = { mini: helper('Mini', { foreign: true }) };
    for (const runsOn of ['here', undefined]) expect(places([only(change('t', { makers: ['mac'], ...(runsOn && { runsOn }) }), chosen('here', foreign))])).toEqual([['machine_lost']]);
    const lost = only(change('t', { makers: ['mac'], runsOn: 'mac' }), chosen('auto', foreign, { away: new Map([['mac', { name: 'MBP', why: 'offline' }]]) }));
    expect(lost).toMatchObject({ kind: 'wait', reasons: [{ code: 'machine_lost', text: expect.stringMatching(/^Waits for MBP: it is not connected\..* only when the owner lets it$/) }] });
  });
});

const near = fc.integer({ min: -60, max: 60 }).map(minutes => now + minutes * MINUTE);
const maybe = <T>(value: fc.Arbitrary<T>) => fc.option(value, { freq: 1 });
const rarely = fc.integer({ min: 0, max: 9 }).map(n => n === 0);

const anyAccount: fc.Arbitrary<AccountState> = fc.record({
  alias: fc.constantFrom('Claude Main', 'Codex Work'),
  enabled: rarely.map(off => !off),
  signedIn: rarely.map(off => !off),
  canWrite: rarely.map(off => !off),
  running: fc.nat(3),
  maxParallel: fc.integer({ min: 1, max: 4 }),
  blocked: rarely.chain(yes => (yes ? fc.constantFrom(null, 'opus').map(model => [{ model, reason: 'No program' }]) : fc.constant([]))),
  readings: fc.array(
    fc.record({
      label: fc.constantFrom('5h', 'weekly'),
      minutes: fc.constant(null),
      usedPct: fc.constantFrom(null, 10, 80, 97, 100),
      resetsAt: fc.option(near),
      model: fc.constantFrom(null, 'opus'),
      observedAt: fc.integer({ min: 0, max: 30 }).map(minutes => now - minutes * MINUTE),
      source: fc.constant('test'),
    }),
    { maxLength: 2 },
  ),
  budgetBlockedUntil: fc.constant(null),
  limitedUntil: fc.option(near, { freq: 1 }),
});
const anyCandidate: fc.Arbitrary<Candidate> = fc
  .record({
    lane: fc.constantFrom('lead' as const, 'role' as const, 'direct' as const, 'worker' as const, 'worker' as const, 'worker' as const),
    isOff: rarely,
    id: fc.uuid(),
    projectId: fc.constantFrom(...projectIds),
    access: fc.constantFrom('read' as const, 'write' as const),
    fullAccess: fc.boolean(),
    priority: fc.integer({ min: -2, max: 2 }),
    createdAt: fc.nat(3),
    notBefore: rarely.chain(yes => (yes ? fc.record({ at: near, why: fc.constantFrom('backoff' as const, 'batching' as const) }) : fc.constant(null))),
    pausedReason: rarely.map(yes => (yes ? 'Paused' : null)),
    boundAccountId: maybe(fc.constantFrom(...accountIds)),
    bindings: fc
      .tuple(fc.shuffledSubarray([...accountIds, 'removed']), fc.array(fc.constantFrom(null, 'claude-opus-5', 'claude-sonnet-5'), { minLength: 5, maxLength: 5 }))
      .map(([ids, models]) => ids.map((accountId, rank) => ({ accountId, rank, model: models[rank] ?? null }))),
    holds: rarely.chain(yes =>
      fc.array(fc.record({ id: fc.uuid(), kind: fc.constantFrom(...holdKindSchema.options), reason: fc.constantFrom('', 'Why'), expiresAt: fc.option(near) }), {
        maxLength: yes ? 2 : 0,
      }),
    ),
    unmergedDeps: rarely.map(yes => (yes ? [{ id: 'dep', title: 'Dep', state: 'review' as const }] : [])),
  })
  .map(c => (c.lane === 'worker' ? c : { ...c, id: c.lane === 'lead' ? c.projectId : c.id, access: 'read' as const }));
const slotUse = fc.record({ total: fc.nat(4), inUse: fc.nat(4) });
const leadSlotUse = fc.record({ total: fc.nat(4), inUse: fc.nat(4), advisers: fc.nat(4) }).map(use => ({ ...use, advisers: Math.min(use.advisers, use.inUse) }));
/** What is left for one kind of work, after what this pass has started. */
const freeFor = (lane: Candidate['lane'], { slots: { lead: leads, worker } }: SchedulerInput, runs: readonly Pick<Candidate, 'lane'>[]): number => {
  const started = (...lanes: Candidate['lane'][]) => runs.filter(r => lanes.includes(r.lane)).length;
  const forLeads = leads.total - leads.inUse - started('lead', 'role', 'direct');
  if (lane === 'worker') return worker.total - worker.inUse - started('worker');
  return lane === 'lead' || lane === 'direct' ? forLeads : Math.min(forLeads, adviserSlots(leads.total) - leads.advisers - started('role'));
};
const anyInput: fc.Arbitrary<SchedulerInput> = fc.record({
  candidates: fc.array(anyCandidate, { maxLength: 14 }),
  accounts: fc.tuple(...accountIds.map(() => anyAccount)).map(list => new Map(list.map((value, i) => [accountIds[i] ?? '', value]))),
  projects: fc
    .tuple(...projectIds.map(() => fc.record({ turnsLeft: fc.nat(6), capResetsAt: fc.option(near), workersRunning: fc.nat(3) })))
    .map(list => new Map(list.map((value, i) => [projectIds[i] ?? '', value]))),
  slots: fc.record({ lead: leadSlotUse, worker: slotUse }),
  resourceBlock: rarely.map(yes => (yes ? { code: 'resources' as const, text: 'Low disk', until: null } : null)),
  sessionAffinityMs: fc.constantFrom(0, affinity),
  now: fc.constant(now),
});

/** An independent and simpler statement of when an account may take a turn. */
const accepts = (candidate: Candidate, model: string | null, a: AccountState, workers: number): boolean =>
  a.enabled &&
  a.signedIn &&
  (candidate.access === 'read' || candidate.fullAccess || a.canWrite) &&
  !(a.limitedUntil !== null && a.limitedUntil > now) &&
  !a.blocked.some(b => model === b.model || (b.model !== null && (model ?? b.model).includes(b.model))) &&
  !a.readings.some(r => (r.model === null || (model ?? r.model).includes(r.model)) && r.usedPct !== null && r.usedPct >= QUOTA_STOP_PCT && readingApplies(r, now)) &&
  (candidate.lane !== 'worker' || workers < a.maxParallel);
const unhindered = (c: Candidate): boolean =>
  !c.isOff &&
  c.pausedReason === null &&
  !(c.notBefore !== null && c.notBefore.at > now) &&
  (c.lane !== 'worker' || (c.unmergedDeps.length === 0 && c.holds.every(h => h.expiresAt !== null && h.expiresAt <= now)));

describe('schedule, for any input', () => {
  const check = (test: (input: SchedulerInput, pairs: { candidate: Candidate; result: ScheduleResult }[]) => void) =>
    fc.assert(
      fc.property(anyInput, input => {
        const results = schedule(input);
        expect(results).toHaveLength(input.candidates.length);
        test(input, input.candidates.map((candidate, i) => ({ candidate, result: results[i] as ScheduleResult })));
      }),
      { numRuns: 1000 },
    );
  const count = <T>(list: T[], where: (item: T) => boolean) => list.filter(where).length;

  it('answers every candidate exactly once, with a usable reason for each wait', async () => {
    await check((_, pairs) => {
      for (const { candidate, result } of pairs) {
        expect([result.lane, result.id]).toEqual([candidate.lane, candidate.id]);
        if (result.kind === 'run') continue;
        expect(result.reasons.length).toBeGreaterThan(0);
        for (const reason of result.reasons) {
          waitReasonSchema.parse(reason);
          expect(reason.text.trim()).not.toBe('');
          if (reason.until !== null) expect(reason.until).toBeGreaterThan(now);
        }
        const times = result.reasons.flatMap(r => (r.until === null ? [] : [r.until]));
        expect(result.until).toBe(times.length > 0 ? Math.min(...times) : null);
      }
    });
  });

  it('never exceeds slots, accounts or turn caps, and runs one lead per project', async () => {
    await check((input, pairs) => {
      const runs = pairs.filter(p => p.result.kind === 'run');
      for (const lane of ['lead', 'role', 'direct', 'worker'] as const) {
        if (runs.some(r => r.candidate.lane === lane)) expect(freeFor(lane, input, runs.map(r => r.candidate))).toBeGreaterThanOrEqual(0);
      }
      for (const [id, project] of input.projects) {
        expect(count(runs, r => r.candidate.projectId === id && r.candidate.lane !== 'direct')).toBeLessThanOrEqual(project.turnsLeft);
        expect(count(runs, r => r.candidate.projectId === id && r.candidate.lane === 'lead')).toBeLessThanOrEqual(1);
      }
      for (const [id, a] of input.accounts) {
        const added = count(runs, r => r.candidate.lane === 'worker' && r.result.kind === 'run' && r.result.accountId === id);
        if (added > 0) expect(a.running + added).toBeLessThanOrEqual(a.maxParallel);
      }
    });
  });

  it('starts only what may start, where it may start', async () => {
    await check((input, pairs) => {
      for (const { candidate, result } of pairs) {
        if (result.kind !== 'run') continue;
        expect(input.resourceBlock).toBeNull();
        expect(unhindered(candidate)).toBe(true);
        const binding = candidate.bindings.find(b => b.accountId === result.accountId);
        const a = input.accounts.get(result.accountId);
        expect(binding && a && accepts(candidate, binding.model, a, a.running)).toBe(true);
      }
    });
  });

  it('leaves nothing waiting that could have started', async () => {
    let judged = 0;
    await check((input, pairs) => {
      const runs = pairs.flatMap(p => (p.result.kind === 'run' ? [{ ...p.candidate, accountId: p.result.accountId }] : []));
      for (const { candidate, result } of pairs) {
        if (result.kind === 'run' || input.resourceBlock || !unhindered(candidate)) continue;
        if (freeFor(candidate.lane, input, runs) <= 0) continue;
        if (candidate.lane !== 'direct' && count(runs, r => r.projectId === candidate.projectId && r.lane !== 'direct') >= (input.projects.get(candidate.projectId)?.turnsLeft ?? 0)) continue;
        if (candidate.lane === 'lead' && runs.some(r => r.lane === 'lead' && r.projectId === candidate.projectId)) continue;
        // One that stays with its conversation waits by choice.
        if (candidate.bindings.some(b => b.accountId === candidate.boundAccountId)) continue;
        judged++;
        for (const { accountId, model } of candidate.bindings) {
          const a = input.accounts.get(accountId);
          if (a) expect(accepts(candidate, model, a, a.running + count(runs, r => r.lane === 'worker' && r.accountId === accountId))).toBe(false);
        }
      }
    });
    expect(judged).toBeGreaterThan(50);
  });

  it('passes no project over that uses fewer slots and has a task that could start', async () => {
    let judged = 0;
    await check((input, pairs) => {
      const workers = pairs.filter(p => p.candidate.lane === 'worker');
      const usedAfter = (id: string) =>
        (input.projects.get(id)?.workersRunning ?? 0) + count(workers, p => p.candidate.projectId === id && p.result.kind === 'run');
      const runs = workers.filter(p => p.result.kind === 'run');
      for (const { candidate, result } of workers) {
        // Only the lack of a slot keeps it: everything else is not a question of sharing.
        if (result.kind !== 'wait' || result.reasons.some(r => r.code !== 'slots')) continue;
        for (const other of runs) {
          if (other.candidate.projectId === candidate.projectId) continue;
          judged++;
          // The other one's last start came when it used no more than this one does.
          expect(usedAfter(other.candidate.projectId) - 1).toBeLessThanOrEqual(usedAfter(candidate.projectId));
        }
      }
    });
    expect(judged).toBeGreaterThan(10);
  });

  it('lets one busy project use every slot when it is alone', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), fc.nat(8), fc.nat(12), (total, inUse, tasks) => {
        const results = run(
          Array.from({ length: tasks }, (_, i) => task(`t${i}`)),
          { ...withAccounts({ a: { maxParallel: 99 } }), slots: { lead: { total: 1, inUse: 1, advisers: 0 }, worker: { total, inUse } }, projects: usage({ p1: inUse, idle: 0 }) },
        );
        expect(count(results, r => r.kind === 'run')).toBe(Math.min(tasks, Math.max(0, total - inUse)));
      }),
    );
  });

  it('gives the same answers whatever order the candidates come in, and changes no input', async () => {
    await fc.assert(
      fc.property(anyInput, fc.array(fc.nat(), { minLength: 14, maxLength: 14 }), (raw, keys) => {
        // Two candidates with the same id would be interchangeable.
        const input = { ...raw, candidates: [...new Map(raw.candidates.map(c => [c.id, c])).values()] };
        const before = structuredClone(input);
        const shuffled = input.candidates.map((c, i) => ({ c, key: keys[i] ?? 0 })).sort((a, b) => a.key - b.key).map(x => x.c);
        const byId = (results: ScheduleResult[]) => new Map(results.map(r => [r.id, r]));
        expect(byId(schedule({ ...input, candidates: shuffled }))).toEqual(byId(schedule(input)));
        expect(input).toEqual(before);
      }),
    );
  });

  const machineIds = ['m1', 'm2', 'm3', 'm4'];
  const anyOffer: fc.Arbitrary<Offer> = fc.record({
    mode: fc.constantFrom('off' as const, 'checks' as const, 'custom' as const, 'custom' as const, 'custom' as const),
    reports: fc.boolean(),
    roles: fc.subarray(['coder', 'tester']),
    slots: fc.constant(8),
    full: fc.boolean(),
    foreign: fc.boolean(),
    free: fc.nat(3),
    lendsToOthers: fc.boolean(),
  });
  const anyHelpers = fc
    .subarray(machineIds, { minLength: 2 })
    .chain(ids =>
      fc
        .array(fc.record({ name: fc.constant('Mac'), offer: anyOffer, accounts: fc.subarray(accountIds).chain(known => fc.array(anyAccount, { minLength: known.length, maxLength: known.length }).map(list => new Map(known.map((id, i) => [id, list[i] as AccountState])))) }), {
          minLength: ids.length,
          maxLength: ids.length,
        })
        .map(list => new Map(ids.map((id, i) => [id, list[i] as HelperState]))),
    );
  /** What a task says about itself once helpers are there. */
  const anyPlace = fc.record({
    kind: fc.constantFrom('report' as const, 'change' as const, undefined),
    role: fc.constantFrom('coder', 'tester'),
    machineId: fc.option(fc.constantFrom(...machineIds), { nil: undefined, freq: 1 }),
    makers: fc.option(fc.subarray(machineIds), { nil: undefined, freq: 1 }),
    runsOn: fc.option(fc.constantFrom('here', ...machineIds), { nil: undefined, freq: 1 }),
  });
  const anyChoice = fc.constantFrom('auto' as const, 'here' as const, 'helpers' as const);

  it('decides the same with helpers that may do nothing as with none', async () => {
    await fc.assert(
      fc.property(anyInput, anyHelpers, (input, helpers) => {
        const idle = new Map([...helpers].map(([id, each]) => [id, { ...each, offer: { ...each.offer, mode: 'checks' as const } }]));
        const projects = new Map([...input.projects].map(([id, project]) => [id, { ...project, helpers: machineIds }]));
        const candidates = input.candidates.map(candidate => ({ ...candidate, kind: 'change' as const, role: 'coder' }));
        const alone = schedule(input);
        expect(schedule({ ...input, candidates, projects, machines: idle })).toEqual(alone);
        // Lent, but the project isn't shared.
        expect(schedule({ ...input, candidates, machines: helpers })).toEqual(alone);
        expect(alone.some(result => 'machineId' in result)).toBe(false);
      }),
      { numRuns: 1000 },
    );
  });

  it('runs work only on a computer that may have it, and never beyond its slots', async () => {
    let there = 0;
    await fc.assert(
      fc.property(anyInput, anyHelpers, fc.array(anyPlace, { minLength: 14, maxLength: 14 }), fc.subarray(machineIds, { minLength: 3 }), anyChoice, (raw, helpers, about, shared, choice) => {
        // The number of turns is set here, for an account as a whole.
        const machines = new Map(
          [...helpers].map(([id, each]) => [id, { ...each, accounts: new Map([...each.accounts].map(([key, a]) => [key, { ...a, maxParallel: raw.accounts.get(key)!.maxParallel }])) }]),
        );
        const candidates = raw.candidates.map((candidate, i): Candidate => {
          const { kind, role, machineId, makers, runsOn } = about[i] ?? {};
          return { ...candidate, ...(candidate.lane === 'worker' && { ...(kind && { kind }), ...(role && { role }), ...(machineId && { machineId }), ...(makers && { makers }), ...(runsOn && { runsOn }) }) };
        });
        const input = { ...raw, candidates, machines, projects: new Map([...raw.projects].map(([id, project]) => [id, { ...project, helpers: shared, runsOn: choice }])) };
        const used = new Map<string, number>();
        const accounts = new Map<string, number>();
        let here = 0;
        for (const [i, result] of schedule(input).entries()) {
          const c = candidates[i] as Candidate;
          if (result.kind === 'wait') {
            expect(result.reasons.length).toBeGreaterThan(0);
            for (const reason of result.reasons) waitReasonSchema.parse(reason);
            continue;
          }
          expect(unhindered(c)).toBe(true);
          if (c.lane === 'worker') accounts.set(result.accountId, (accounts.get(result.accountId) ?? 0) + 1);
          const binding = c.bindings.find(b => b.accountId === result.accountId);
          if (result.machineId === undefined) {
            expect([c.machineId, c.makers?.length ?? 0]).toEqual([undefined, 0]);
            // With a folder or a conversation here, it stays.
            if (c.lane === 'worker' && c.kind !== undefined && c.boundAccountId === null) expect(['auto', 'here']).toContain(c.runsOn ?? choice);
            if (c.lane === 'worker') here++;
            continue;
          }
          const wanted = c.runsOn ?? choice;
          expect(['auto', 'helpers', result.machineId].includes(wanted) || c.machineId === result.machineId || c.makers?.includes(result.machineId)).toBe(true);
          there++;
          const { offer, accounts: known } = machines.get(result.machineId)!;
          used.set(result.machineId, (used.get(result.machineId) ?? 0) + 1);
          expect([c.lane, offer.mode, shared.includes(result.machineId), c.machineId ?? result.machineId]).toEqual(['worker', 'custom', true, result.machineId]);
          expect(c.kind === 'report' ? offer.reports : offer.roles.includes(c.role!)).toBe(true);
          expect(offer.foreign || (c.makers ?? []).every(maker => maker === result.machineId)).toBe(true);
          expect(offer.full || !c.fullAccess || c.access === 'read').toBe(true);
          expect(binding && accepts(c, binding.model, known.get(result.accountId)!, 0)).toBe(true);
        }
        for (const [id, count] of used) expect(count).toBeLessThanOrEqual(machines.get(id)!.offer.free);
        for (const [id, count] of accounts) expect(raw.accounts.get(id)!.running + count).toBeLessThanOrEqual(raw.accounts.get(id)!.maxParallel);
        if (here > 0) expect(here).toBeLessThanOrEqual(raw.slots.worker.total - raw.slots.worker.inUse);
      }),
      { numRuns: 2000 },
    );
    expect(there).toBeGreaterThan(30);
  });
});
