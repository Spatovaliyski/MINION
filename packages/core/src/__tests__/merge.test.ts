import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { gateStatusSchema, type GateRunView, type ReviewFlag, type TaskCore, type TaskEvent } from '@orc/contracts';
import { canMerge, gateEvidence, gatesOf, mergeApprover, transition } from '../index.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const config = { hash: 'h1', gates: [{ name: 'types' }, { name: 'unit' }] };
const run = (gate: string, patch: Partial<GateRunView> = {}): GateRunView => ({
  id: `${gate}-1`,
  taskId: 't1',
  phase: 'merge',
  gate,
  sha: B,
  configHash: 'h1',
  status: 'passed',
  exitCode: 0,
  startedAt: 100,
  endedAt: 200,
  ...patch,
});
const passed = [run('types'), run('unit')];

describe('gatesOf', () => {
  it('leaves gates out before the review, and never before a merge', () => {
    const gates = [{ name: 'types', beforeReview: true }, { name: 'app', beforeReview: false }];
    expect(gatesOf('verify', gates)).toEqual([gates[0]]);
    expect(gatesOf('merge', gates)).toEqual(gates);
  });
});

describe('gateEvidence', () => {
  it('passes with a pass for every gate, whichever phase it came from', () => {
    expect(gateEvidence(config, B, [run('types', { phase: 'verify' }), run('unit')], 'any').passed).toBe(true);
  });

  it.each([
    ['another commit', { sha: A }, 'missing'],
    ['another config', { configHash: 'h0' }, 'missing'],
    ['an aborted run', { status: 'aborted', exitCode: null }, 'missing'],
    ['a running gate', { status: 'running', exitCode: null, endedAt: null }, 'running'],
    ['a failure', { status: 'failed', exitCode: 1 }, 'failed'],
    ['a timeout', { status: 'timeout', exitCode: null }, 'failed'],
    ['a pass without exit code 0', { exitCode: null }, 'failed'],
  ] as const)('does not accept %s', (_, patch, where) => {
    const evidence = gateEvidence(config, B, [run('types'), run('unit', patch)], 'any');
    expect(evidence.passed).toBe(false);
    expect(evidence[where]).toEqual(['unit']);
  });

  it('lets the newest finished or running attempt decide', () => {
    const failed = run('unit', { status: 'failed', exitCode: 1, startedAt: 300 });
    expect(gateEvidence(config, B, [failed, ...passed], 'any').failed).toEqual(['unit']);
    expect(gateEvidence(config, B, [failed, run('types'), run('unit', { startedAt: 400 })], 'any').passed).toBe(true);
    expect(gateEvidence(config, B, [...passed, run('unit', { status: 'aborted', exitCode: null, startedAt: 500 })], 'any').passed).toBe(true);
  });

  it('leaves out what another computer says when only runs here count, also before it looks for the newest', () => {
    const there = run('unit', { machineId: 'mac', startedAt: 9_000 });
    expect(gateEvidence(config, B, [run('types'), there], 'any').passed).toBe(true);
    expect(gateEvidence(config, B, [run('types'), there], 'here')).toMatchObject({ passed: false, missing: ['unit'] });
    expect(gateEvidence(config, B, [run('types'), run('unit', { status: 'failed', exitCode: 1 }), there], 'here').failed).toEqual(['unit']);
    const failedThere = { ...there, status: 'failed', exitCode: 1 } as const;
    expect(gateEvidence(config, B, [...passed, failedThere], 'here').passed).toBe(true);
  });
});

describe('mergeApprover', () => {
  const gates = config.gates;
  const flag = (kind: ReviewFlag['kind']): ReviewFlag[] => [{ kind, path: 'x' }];

  it.each([
    ['manual', gates, [], 'owner'],
    ['lead', gates, [], 'lead'],
    ['auto', gates, [], 'nobody'],
    ['lead', [], [], 'owner'],
    ['auto', [], [], 'owner'],
    ['auto', gates, flag('protected'), 'owner'],
    ['lead', gates, flag('gate_script_changed'), 'owner'],
    ['auto', gates, flag('tests_removed'), 'nobody'],
    ['lead', gates, flag('tests_skipped'), 'lead'],
  ] as const)('%s, gates %o, flags %o: %s', (policy, someGates, flags, who) =>
    expect(mergeApprover({ policy, gates: someGates, flags, isOwners: false, makers: [], freshReview: false, isReviewed: false })).toBe(who),
  );

  it.each([
    ['lead', 'check_settings_changed', {}, 'reviewer'],
    ['auto', 'check_settings_changed', {}, 'reviewer'],
    ['manual', 'check_settings_changed', {}, 'owner'],
    ['lead', 'check_settings_changed', { isReviewed: true }, 'nobody'],
    // Without the owner's word for it, a review counts for nothing.
    ['auto', 'check_settings_changed', { freshReview: false, isReviewed: true }, 'owner'],
    ['auto', 'check_settings_changed', { makers: ['mac'], isReviewed: true }, 'owner'],
    ['auto', 'check_settings_changed', { isOwners: true, isReviewed: true }, 'owner'],
    ['auto', 'protected', { isReviewed: true }, 'owner'],
    ['auto', 'gate_script_changed', { isReviewed: true }, 'owner'],
  ] as const)('%s, where a fresh review may decide about settings, with %s and %o: %s', (policy, kind, more, who) =>
    expect(mergeApprover({ policy, gates, flags: [...flag(kind), ...flag('check_settings_changed')], isOwners: false, makers: [], freshReview: true, isReviewed: false, ...more })).toBe(who),
  );

  it.each(['manual', 'lead', 'auto'] as const)('%s: the owner decides about the work of a role that reports to them', policy =>
    expect(mergeApprover({ policy, gates, flags: [], isOwners: true, makers: [], freshReview: true, isReviewed: true })).toBe('owner'),
  );

  it.each([
    ['manual', 'owner'],
    ['lead', 'lead'],
    ['auto', 'owner'],
  ] as const)('%s: work of another computer never goes without an approval: %s', (policy, who) =>
    expect(mergeApprover({ policy, gates, flags: [], isOwners: false, makers: ['mac'], freshReview: false, isReviewed: false })).toBe(who),
  );
});

describe('canMerge', () => {
  const input = { state: 'merging', policy: 'manual', flags: [], isOwners: false, makers: [], freshReview: false, isReviewed: false, config, headSha: A, mergeSha: B, ownerApprovedSha: A, runs: passed } as const;

  it('merges an approved head whose merge result passed', () => expect(canMerge(input)).toEqual({ ok: true }));

  it('does not accept gates that passed only on the head', () => {
    const result = canMerge({ ...input, runs: passed.map(r => ({ ...r, sha: A })) });
    expect(result).toMatchObject({ ok: false, blockers: [{ code: 'gates', evidence: { missing: ['types', 'unit'] } }] });
  });

  it('does not accept a commit that passed only some gates, also when it is the head itself', () => {
    const result = canMerge({ ...input, mergeSha: A, runs: [run('types', { sha: A, phase: 'verify' })] });
    expect(result).toMatchObject({ ok: false, blockers: [{ code: 'gates', evidence: { missing: ['unit'] } }] });
  });

  it('does not accept an approval for another head', () => {
    expect(canMerge({ ...input, ownerApprovedSha: B })).toEqual({ ok: false, blockers: [{ code: 'owner_approval' }] });
  });

  it('asks the owner when the base branch no longer has gates', () => {
    const noGates = { ...input, policy: 'auto', config: { hash: 'h2', gates: [] }, ownerApprovedSha: null } as const;
    expect(canMerge(noGates)).toEqual({ ok: false, blockers: [{ code: 'owner_approval' }] });
    expect(canMerge({ ...noGates, ownerApprovedSha: A })).toEqual({ ok: true });
  });

  it('waits for the owner when the role reports to them, whatever the policy says', () => {
    const own = { ...input, policy: 'auto', isOwners: true, ownerApprovedSha: null } as const;
    expect(canMerge(own)).toEqual({ ok: false, blockers: [{ code: 'owner_approval' }] });
    expect(canMerge({ ...own, ownerApprovedSha: A })).toEqual({ ok: true });
  });

  it('does not accept a pass of another computer, and asks the owner about its work', () => {
    const there = { ...input, runs: [run('types'), run('unit', { machineId: 'mac' })] };
    expect(canMerge(there)).toMatchObject({ ok: false, blockers: [{ code: 'gates', evidence: { missing: ['unit'] } }] });
    const made = { ...input, policy: 'auto', makers: ['mac'], ownerApprovedSha: null } as const;
    expect(canMerge(made)).toEqual({ ok: false, blockers: [{ code: 'owner_approval' }] });
    expect(canMerge({ ...made, ownerApprovedSha: A })).toEqual({ ok: true });
  });

  it('works only in merging', () => {
    expect(canMerge({ ...input, state: 'review' })).toEqual({ ok: false, blockers: [{ code: 'not_merging' }] });
  });

  /**
   * A daemon that records a merge only when `canMerge` allows it, driven through random histories
   * of gate results, new commits and changed configs. Nothing may merge without fresh proof.
   */
  it('merges only with every current gate passed for the exact commit', async () => {
    const sha = fc.constantFrom(A, B, 'c'.repeat(40));
    const hash = fc.constantFrom('h1', 'h2');
    const step = fc.oneof(
      fc.record({ do: fc.constant('gate' as const), gate: fc.constantFrom('types', 'unit'), sha, hash, status: fc.constantFrom(...gateStatusSchema.options) }),
      // Every gate of the current config on the current commit, so that some histories get through.
      fc.record({ do: fc.constant('gates' as const), status: fc.constantFrom('passed' as const, 'passed' as const, 'failed' as const) }),
      fc.record({ do: fc.constant('commit' as const), sha }),
      fc.record({ do: fc.constant('config' as const), hash, gates: fc.subarray(['types', 'unit']) }),
      fc.record({ do: fc.constant('merge' as const) }),
      fc.record({ do: fc.constant('approve' as const), sha }),
      fc.record({ do: fc.constant('event' as const), event: fc.constantFrom<TaskEvent>({ t: 'base_moved' }, { t: 'base_blocked' }, { t: 'merged' }) }),
    );
    // Merges with gates only, to notice when the histories no longer reach any.
    let merges = 0;
    await fc.assert(
      fc.property(fc.constantFrom('manual', 'lead', 'auto'), fc.array(step, { minLength: 10, maxLength: 40, size: 'max' }), (policy, steps) => {
        let task: TaskCore = { state: 'merging', correctivePasses: 0, conflicts: 0, errorCount: 0, nudges: 0, interruptions: 0, mergeRecorded: false };
        let current = { hash: 'h1', gates: [{ name: 'types' }, { name: 'unit' }] };
        let mergeSha = A;
        let ownerApprovedSha: string | null = null;
        const runs: GateRunView[] = [];
        for (const [at, s] of steps.entries()) {
          if (task.state !== 'merging') break;
          if (s.do === 'gate') runs.push(run(s.gate, { sha: s.sha, configHash: s.hash, status: s.status, exitCode: s.status === 'passed' ? 0 : 1, startedAt: at }));
          if (s.do === 'gates') {
            for (const { name } of current.gates) {
              runs.push(run(name, { sha: mergeSha, configHash: current.hash, status: s.status, exitCode: s.status === 'passed' ? 0 : 1, startedAt: at }));
            }
          }
          if (s.do === 'approve') ownerApprovedSha = s.sha;
          // A new merge result or config can only appear while no merge is recorded.
          if (s.do === 'commit' && !task.mergeRecorded) mergeSha = s.sha;
          if (s.do === 'config' && !task.mergeRecorded) current = { hash: s.hash, gates: s.gates.map(name => ({ name })) };
          if (s.do === 'merge') {
            const verdict = canMerge({ state: task.state, policy, flags: [], isOwners: false, makers: [], freshReview: false, isReviewed: false, config: current, headSha: A, mergeSha, ownerApprovedSha, runs });
            if (!verdict.ok) continue;
            for (const gate of current.gates) {
              const last = runs.findLast(r => r.gate === gate.name && r.sha === mergeSha && r.configHash === current.hash && r.status !== 'aborted');
              expect(last?.status).toBe('passed');
            }
            if (current.gates.length === 0 || policy === 'manual') expect(ownerApprovedSha).toBe(A);
            const recorded = transition(task, { t: 'merge_recorded' });
            if (recorded.ok) task = recorded.next;
          }
          if (s.do === 'event') {
            const wasRecorded = task.mergeRecorded;
            const result = transition(task, s.event);
            if (!result.ok) continue;
            task = result.next;
            if (task.state === 'merged') {
              if (current.gates.length > 0) merges++;
              expect(wasRecorded).toBe(true);
            }
          }
        }
      }),
      { numRuns: 2000 },
    );
    expect(merges).toBeGreaterThan(50);
  });
});
