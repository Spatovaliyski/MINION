import { describe, expect, it } from 'vitest';
import { windowCovers } from '@orc/contracts';
import { readSnapshot, readSnapshots } from '../protocol.ts';
import { labelOf, RateLimits } from '../quota.ts';

const NOW = 1_800_000_000_000;
const seconds = (fromNow: number) => NOW / 1000 + fromNow;
const window = (usedPercent: number, windowDurationMins: number | null, resetsAt: number | null = seconds(3600)) => ({ usedPercent, windowDurationMins, resetsAt });
const full = (more = {}) => readSnapshot({ limitId: 'codex', primary: window(12, 300), secondary: window(60, 10_080, seconds(86_400)), ...more });

describe('window labels', () => {
  it.each([
    [300, '5h'],
    [299, '5h'],
    [10_080, 'weekly'],
    [10_079, 'weekly'],
    [1440, '1d'],
    [43_200, 'monthly'],
    [45, '45m'],
    [null, 'primary'],
  ])('%s minutes is %s', (minutes, label) => expect(labelOf(minutes, 'primary')).toBe(label));
});

describe('RateLimits', () => {
  it('converts a complete reading', () => {
    expect(new RateLimits().replace([full()])).toEqual([
      { label: '5h', minutes: 300, usedPct: 12, resetsAt: NOW + 3_600_000, model: null },
      { label: 'weekly', minutes: 10_080, usedPct: 60, resetsAt: NOW + 86_400_000, model: null },
    ]);
  });

  it('reports only what a sparse update says', () => {
    const limits = new RateLimits();
    limits.replace([full()]);
    expect(limits.merge(readSnapshot({ limitId: 'codex', primary: null, secondary: null }))).toEqual([]);
    expect(limits.merge(readSnapshot({ limitId: null, primary: { usedPercent: 15 }, secondary: null }))).toEqual([
      { label: '5h', minutes: 300, usedPct: 15, resetsAt: NOW + 3_600_000, model: null },
    ]);
  });

  it('keeps unknown apart from zero', () => {
    expect(new RateLimits().replace([readSnapshot({ primary: { windowDurationMins: 300 } })])).toEqual([{ label: '5h', minutes: 300, usedPct: null, resetsAt: null, model: null }]);
  });

  it('drops the old reset time when usage has fallen', () => {
    const limits = new RateLimits();
    limits.replace([full({ primary: window(99, 300) })]);
    expect(limits.merge(readSnapshot({ primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null } }))[0]?.resetsAt).toBeNull();
  });

  it('gives each limit its own labels', () => {
    const snapshots = readSnapshots({
      rateLimits: {},
      rateLimitsByLimitId: { codex: { primary: window(1, 300) }, codex_other: { limitName: 'GPT Spark', primary: window(2, 300), secondary: window(3, 300) } },
    });
    expect(new RateLimits().replace(snapshots).map(({ label }) => label)).toEqual(['5h', '5h-gpt-spark', '5h-2-gpt-spark']);
  });

  it('says which model a limit is about, and never takes an unknown one for the whole account', () => {
    const modelOf = (snapshot: object) => new RateLimits().replace([readSnapshot({ primary: window(100, 300), ...snapshot })])[0]!;
    const spark = modelOf({ limitId: 'codex_bengalfox', limitName: 'GPT-5.3-Codex-Spark' });
    expect(spark.model).toBe('gpt-5.3-codex-spark');
    expect([windowCovers(spark, 'gpt-5.3-codex-spark'), windowCovers(spark, 'gpt-5.5')]).toEqual([true, false]);
    expect(modelOf({ limitId: 'codex_new', normalModelSlug: 'gpt-6' }).model).toBe('gpt-6');
    expect(modelOf({ limitId: 'code_review' }).model).toBe('code_review');
    expect(modelOf({ limitId: null }).model).toBeNull();
  });

  it('includes a spending cap, unless it is unlimited', () => {
    const cap = (limit: string) => readSnapshot({ individualLimit: { limit, used: '5', remainingPercent: 30, resetsAt: seconds(60) } });
    expect(new RateLimits().replace([cap('20')])).toEqual([{ label: 'spend', minutes: null, usedPct: 70, resetsAt: NOW + 60_000, model: null }]);
    expect(new RateLimits().replace([cap('unlimited')])).toEqual([]);
  });

  describe('when a limit ends', () => {
    const endOf = (primary: number, secondary: number) => {
      const limits = new RateLimits();
      limits.replace([full({ primary: window(primary, 300), secondary: window(secondary, 10_080, seconds(86_400)) })]);
      return limits.limitReached(null, NOW)?.resetsAt ?? null;
    };
    it('is the reset of the window that is used up', () => expect(endOf(100, 60)).toBe(NOW + 3_600_000));
    it('is the later one when both are', () => expect(endOf(100, 100)).toBe(NOW + 86_400_000));
    it('accepts a slightly older number', () => expect(endOf(98, 60)).toBe(NOW + 3_600_000));
    it('is unknown when no window explains it', () => expect(endOf(20, 60)).toBeNull());
    it('is never in the past', () => {
      const limits = new RateLimits();
      limits.replace([full({ primary: window(100, 300, seconds(-5)) })]);
      expect(limits.limitReached(null, NOW)).toBeNull();
    });
    it('names the model when only its own limit is used up', () => {
      const limits = new RateLimits();
      limits.replace([full(), readSnapshot({ limitId: 'x', limitName: 'Spark', primary: window(100, 300), secondary: window(100, 10_080, seconds(90_000)) })]);
      expect(limits.limitReached('gpt-spark', NOW)).toEqual({ resetsAt: NOW + 90_000_000, model: 'spark' });
      expect(limits.limitReached(null, NOW)).toEqual({ resetsAt: NOW + 90_000_000, model: 'spark' });
      expect(limits.limitReached('gpt-5.5', NOW)).toBeNull();
    });
    it('is the latest one of the account and the model', () => {
      const limits = new RateLimits();
      const spark = (reset: number) => readSnapshot({ limitId: 'x', limitName: 'Spark', primary: window(100, 300, seconds(reset)) });
      limits.replace([full({ primary: window(100, 300) }), spark(60)]);
      expect(limits.limitReached('spark', NOW)).toEqual({ resetsAt: NOW + 3_600_000, model: null });
      limits.merge(spark(7200));
      expect(limits.limitReached('spark', NOW)).toEqual({ resetsAt: NOW + 7_200_000, model: 'spark' });
    });
  });
});
