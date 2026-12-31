import { beforeEach, describe, expect, it } from 'vitest';
import type { Id, MachineLimits, SchedulerInput, WaitReason } from '@orc/contracts';
import type { Core } from '../core.ts';
import { createSlots, type Slots } from './slots.ts';

let limits: MachineLimits;
/** Checks that run, by project. */
let checks: Id[];
/** Agents that run, and tasks that wait for one. */
let agents: number;
let ready: number;
let order: string[];
let slots: Slots;
/** What the owner reads about each waiting check. */
let told: Record<Id, string[]>;

const input = (): SchedulerInput => ({
  candidates: Array.from({ length: ready }, (_, i) => ({
    lane: 'worker' as const,
  isOff: false,
    id: `task-${i}`,
    projectId: 'a',
    access: 'write' as const,
    fullAccess: false,
    priority: 0,
    createdAt: i,
    notBefore: null,
    pausedReason: null,
    boundAccountId: null,
    bindings: [{ accountId: 'acc', rank: 0, model: null }],
    holds: [],
    unmergedDeps: [],
  })),
  accounts: new Map([['acc', { alias: 'A', enabled: true, signedIn: true, canWrite: true, running: 0, maxParallel: 9, blocked: [], readings: [], budgetBlockedUntil: null, limitedUntil: null }]]),
  projects: new Map(['a', 'b'].map(id => [id, { turnsLeft: 100, capResetsAt: null, workersRunning: checks.filter(other => other === id).length + (id === 'a' ? agents : 0) }])),
  slots: { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: limits.workerSlots, inUse: checks.length + agents } },
  resourceBlock: limits.resourceBlock,
  sessionAffinityMs: 0,
  now: 0,
});

beforeEach(() => {
  limits = { leadSlots: 1, workerSlots: 2, resourceBlock: null };
  checks = [];
  agents = 0;
  ready = 0;
  order = [];
  told = {};
  const w = { task: () => ({ projectId: 'a' }), setTaskWait: (id: Id, reasons: WaitReason[]) => void (told[id] = reasons.map(({ text }) => text)) };
  slots = createSlots({ store: { read: { schedulerInput: input }, tx: (change: (writer: typeof w) => void) => change(w) }, clock: () => 0 } as unknown as Core, () => limits);
});

const ask = (name: string, { projectId = 'a', phase = 'verify' as 'verify' | 'merge', priority = 0, signal = new AbortController().signal } = {}) =>
  slots.take({ taskId: name, projectId, phase, priority }, () => {
    order.push(name);
    checks.push(projectId);
    return { name };
  }, signal);

describe('the last free slot', () => {
  it('goes to checks and agents in turn', () => {
    limits.workerSlots = 1;
    ready = 5;
    void ask('check 1');
    void ask('check 2');
    expect(order).toEqual(['check 1']);
    checks = [];
    expect(told).toEqual({ 'check 1': [], 'check 2': ['All worker slots are in use'] });
    // Now an agent may have it. The dispatcher needn't leave it alone.
    slots.serve();
    expect(told['check 2']).toEqual(['The last free worker slot goes to an agent first']);
    expect([order, slots.reserved()]).toEqual([['check 1'], 0]);
    agents = 1;
    slots.agentStarted();
    // And while that works, the dispatcher learns that the next one is for a check.
    expect(slots.reserved()).toBe(1);
    agents = 0;
    slots.serve();
    expect(order).toEqual(['check 1', 'check 2']);
  });

  it('goes to the next check when no agent could use it', () => {
    limits.workerSlots = 1;
    void ask('check 1');
    void ask('check 2');
    checks = [];
    slots.serve();
    expect(order).toEqual(['check 1', 'check 2']);
    expect(slots.reserved()).toBe(0);
  });
});

it('prefers merges and high priorities in a project, and the project that uses less', () => {
  limits.workerSlots = 0;
  void ask('a verify');
  void ask('a urgent', { priority: 9 });
  void ask('a merge', { phase: 'merge' });
  void ask('b verify', { projectId: 'b' });
  limits.workerSlots = 9;
  slots.serve();
  expect(order).toEqual(['a merge', 'b verify', 'a urgent', 'a verify']);
});

it('starts nothing while memory is low, and forgets a check that was stopped', async () => {
  limits.resourceBlock = { code: 'resources', text: 'Low memory', until: null };
  const stop = new AbortController();
  const given = ask('stopped', { signal: stop.signal });
  const other = ask('other');
  expect(told).toEqual({ stopped: ['Low memory'], other: ['Low memory'] });
  stop.abort();
  expect(await given).toBeNull();
  expect(told).toEqual({ stopped: [], other: ['Low memory'] });
  limits.resourceBlock = null;
  slots.serve();
  expect(await other).toEqual({ name: 'other' });
  expect(order).toEqual(['other']);
  expect(told.other).toEqual([]);
  expect(await ask('too late', { signal: stop.signal })).toBeNull();
});
