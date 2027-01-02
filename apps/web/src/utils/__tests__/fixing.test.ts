import type { TFunction } from 'i18next';
import { task, T0 } from '../../testing/fixtures';
import { fixingOf, stateLabel } from '../fixing';

const OLD = 'a'.repeat(40);
const conflict = { headSha: OLD, baseSha: 'b'.repeat(40), files: ['a.ts'], with: [], isReviewed: false, at: T0 };
const back = { state: 'running', headSha: OLD, correctivePasses: 1 } as const;
const t = ((key: string) => key) as unknown as TFunction;

describe('fixingOf', () => {
  it.each([
    ['conflict', { ...back, lastError: 'It conflicts with main', conflict }],
    ['checks', { ...back, lastError: 'The check "test" failed' }],
    ['checks', { ...back, lastError: 'The checks "lint" and "test" failed after the merge with the latest main' }],
    ['review', { ...back, lastError: 'Use the shop colours' }],
    // The conflict is older than the work that the checks refused.
    ['checks', { ...back, headSha: 'c'.repeat(40), lastError: 'The check "test" failed', conflict }],
    [null, { ...back, state: 'verifying', lastError: 'The check "test" failed' }],
    [null, { ...back, lastError: null }],
    [null, { ...back, correctivePasses: 0, lastError: 'The agent stopped' }],
  ] as const)('should find %s', (fixing, o) => expect(fixingOf(task(o))).toBe(fixing));
});

describe('stateLabel', () => {
  it('should leave every other state its own word', () => {
    const row = task({ ...back, lastError: 'The check "test" failed' });
    expect(stateLabel(row, 'working', t)).toBe('task.fixing.checks');
    expect(stateLabel(row, 'needs_you', t)).toBeUndefined();
  });
});
