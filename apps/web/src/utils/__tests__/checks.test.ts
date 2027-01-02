import type { GateRunView } from '@orc/contracts';
import { T0, task } from '../../testing/fixtures';
import { checksOf } from '../checks';

const SHA = 'a'.repeat(40);
const run = (gate: string, status: GateRunView['status'], o: Partial<GateRunView> = {}): GateRunView => ({ id: `${gate}-${status}`, taskId: 't1', phase: 'verify', gate, sha: SHA, configHash: 'h', status, exitCode: status === 'passed' ? 0 : 1, startedAt: T0, endedAt: T0 + 1, ...o });
const review = task({ state: 'review', headSha: SHA });

describe('checksOf', () => {
  it.each([
    ['passed', [run('lint', 'passed'), run('test', 'passed')]],
    ['failed', [run('lint', 'passed'), run('test', 'timeout')]],
    // It ran again and passed.
    ['passed', [run('test', 'passed', { startedAt: T0 + 5 }), run('test', 'failed')]],
    [null, [run('lint', 'passed'), run('test', 'running')]],
    [null, [run('lint', 'failed', { sha: 'b'.repeat(40) }), run('test', 'failed', { taskId: 't2' })]],
    [null, []],
  ] as const)('should be %s', (result, runs) => expect(checksOf(review, runs)).toBe(result));

  it('should say nothing before the last check has begun, and nothing about finished work', () => {
    expect(checksOf({ ...review, state: 'verifying' }, [run('lint', 'passed')])).toBeNull();
    expect(checksOf({ ...review, state: 'merged' }, [run('lint', 'passed')])).toBeNull();
  });
});
