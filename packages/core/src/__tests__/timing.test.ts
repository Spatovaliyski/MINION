import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LIMIT_RETRY_FIRST_MS, LIMIT_RETRY_MAX_MS } from '@orc/contracts';
import { clockTime, leadPauseReason, limitBackoff, machineLimits, overloadBackoff, OVERLOAD_RETRY_FIRST_MS, OVERLOAD_RETRY_MAX_MS, wakeAt } from '../index.ts';
import { wakeCases } from '../testing/wake-cases.ts';

const now = 1_000_000;
const MINUTE = 60_000;
const GB = 1024 ** 3;

describe('wakeAt', () => {
  it.each(wakeCases)('$name', ({ messages, notBefore, wakeAt: expected }) => {
    expect(wakeAt(messages, notBefore)).toBe(expected);
    expect(wakeAt(messages.toReversed(), notBefore)).toBe(expected);
  });
});

describe('limitBackoff', () => {
  it('trusts a reset time in the future', () => {
    expect(limitBackoff({ resetsAt: now + 5, strikes: 2, now })).toEqual({ limitedUntil: now + 5, limitStrikes: 2 });
  });

  it.each([null, now, now - 1])('doubles up to two hours when the reset time is %s', resetsAt => {
    const waits: number[] = [];
    let strikes = 0;
    for (let i = 0; i < 6; i++) {
      const next = limitBackoff({ resetsAt, strikes, now });
      waits.push((next.limitedUntil - now) / MINUTE);
      strikes = next.limitStrikes;
    }
    expect(waits).toEqual([15, 30, 60, 120, 120, 120]);
  });

  it('always waits, however long the row', async () => {
    await fc.assert(
      fc.property(fc.option(fc.nat(3 * now)), fc.nat(5000), (resetsAt, strikes) => {
        const { limitedUntil } = limitBackoff({ resetsAt, strikes, now });
        expect(limitedUntil).toBeGreaterThan(now);
        if (resetsAt === null) {
          expect(limitedUntil).toBeGreaterThanOrEqual(now + LIMIT_RETRY_FIRST_MS);
          expect(limitedUntil).toBeLessThanOrEqual(now + LIMIT_RETRY_MAX_MS);
        }
      }),
    );
  });
});

describe('overloadBackoff', () => {
  it('spreads over the second half of the wait', () => {
    expect(overloadBackoff({ earlier: 0, retryAfterMs: null, random: 0, now })).toBe(now + OVERLOAD_RETRY_FIRST_MS / 2);
    expect(overloadBackoff({ earlier: 0, retryAfterMs: null, random: 1, now })).toBe(now + OVERLOAD_RETRY_FIRST_MS);
    expect(overloadBackoff({ earlier: 99, retryAfterMs: null, random: 1, now })).toBe(now + OVERLOAD_RETRY_MAX_MS);
  });

  it('never comes back earlier than the provider asked', () => {
    expect(overloadBackoff({ earlier: 0, retryAfterMs: 3_600_000, random: 0, now })).toBe(now + 3_600_000);
  });
});

describe('leadPauseReason', () => {
  it('stops the fourth turn, not the third', () => {
    expect([0, 1, 2].map(turns => leadPauseReason(turns))).toEqual([null, null, null]);
    expect(leadPauseReason(3)).toMatch(/^The Manager ran 3 turns in a row/);
    expect(leadPauseReason(3, 'Designer')).toMatch(/^Designer ran 3 turns in a row/);
    expect(leadPauseReason(2, 'The Manager', 9)).toBeNull();
    expect(leadPauseReason(0, 'The Manager', 10)).toMatch(/^The Manager read 10 answers of other roles and requests of workers in a row/);
  });
});

describe('machineLimits', () => {
  const roomy = { ramFree: 20 * GB, ramOurs: 0, diskFree: 100 * GB };

  const auto = { leadSlots: 2, workerSlots: null };

  it('does not block a machine with room', () => expect(machineLimits(roomy, auto)).toEqual({ leadSlots: 2, workerSlots: 3, resourceBlock: null }));

  it("keeps the owner's own number of slots", () =>
    expect(machineLimits(roomy, { leadSlots: 4, workerSlots: 7 })).toMatchObject({ leadSlots: 4, workerSlots: 7 }));

  it('leaves memory for the leads', () => {
    const ram = { ...roomy, ramFree: 5 * GB };
    expect([1, 2, 4].map(leadSlots => machineLimits(ram, { ...auto, leadSlots }).workerSlots)).toEqual([2, 2, 1]);
  });

  it('does not lose slots when the memory went to our own agents', () => {
    expect(machineLimits({ ...roomy, ramFree: 4 * GB, ramOurs: 4 * GB }, auto).workerSlots).toBe(3);
  });

  it('stops new work on low disk or memory, with a text that does not change with every poll', () => {
    const low = machineLimits({ ...roomy, diskFree: 9 * GB }, auto).resourceBlock;
    expect(low).toMatchObject({ code: 'resources', until: null });
    expect(low?.text).toContain('10 GB of disk');
    expect(machineLimits({ ...roomy, diskFree: 8 * GB }, auto).resourceBlock).toEqual(low);
    const both = machineLimits({ ramFree: GB, ramOurs: 0, diskFree: GB }, auto).resourceBlock;
    expect(both?.text).toMatch(/disk space.* and .*memory/);
  });

  it("stops new work above the owner's limit for the app's own files", () => {
    expect(machineLimits(roomy, auto, null).resourceBlock).toBeNull();
    expect(machineLimits(roomy, auto, 20).resourceBlock).toEqual({ code: 'resources', text: 'No new work starts while the files of MINION take more than 20 GB', until: null });
  });
});

describe('clockTime', () => {
  const at = Date.UTC(2027, 0, 1, 23, 30);

  it('shows the day only when it is another one', () => {
    expect(clockTime(at, at - 3_600_000, 'UTC')).toBe('11:30PM');
    expect(clockTime(at, at - 24 * 3_600_000, 'UTC')).toBe('Fri, Jan 1, 11:30PM');
  });

  it.each([
    [0, '12:00AM'],
    [9, '9:00AM'],
    [12, '12:00PM'],
    [21, '9:00PM'],
  ])('names hour %i in AM or PM, without a space or a leading zero', (hour, text) => {
    const moment = Date.UTC(2027, 0, 1, hour);
    expect(clockTime(moment, moment, 'UTC')).toBe(text);
  });

  it('goes by the day in the given time zone', () => {
    expect(clockTime(at, at - 29 * 60_000, 'Europe/Ljubljana')).toBe('12:30AM');
    expect(clockTime(at, at - 31 * 60_000, 'Europe/Ljubljana')).toBe('Sat, Jan 2, 12:30AM');
  });
});
