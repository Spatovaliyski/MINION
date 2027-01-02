import type { WorkingNow } from '@orc/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuitting } from './quitting.ts';

const setup = (now: WorkingNow, answer = false) => {
  const parts = {
    working: vi.fn(async () => now),
    ask: vi.fn(async (_now: WorkingNow | null, _signal: AbortSignal) => answer),
    mayLeave: vi.fn(async () => true),
    quit: vi.fn(),
  };
  return { ...parts, quitting: createQuitting(parts) };
};
/** As the system's dialog does it: a question that is taken away counts as "Cancel". */
const untilTakenAway = (_now: WorkingNow | null, signal: AbortSignal) => new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false)));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('createQuitting', () => {
  it.each([
    ['an agent or a check of this computer', { own: 1, others: [] }],
    ['work for another computer', { own: 0, others: ['PC'] }],
  ])('asks about %s, and quits only on a yes', async (_, now) => {
    const no = setup(now);
    await no.quitting.want();
    expect(no.ask).toHaveBeenCalledExactlyOnceWith(now, expect.any(AbortSignal));
    expect(no.quit).not.toHaveBeenCalled();

    const yes = setup(now, true);
    await yes.quitting.want();
    expect(yes.quit).toHaveBeenCalledTimes(1);
  });

  it('asks nothing when nobody works', async () => {
    const { quitting, ask, quit } = setup({ own: 0, others: [] });
    await quitting.want();
    expect(ask).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('leaves it to the owner when nobody can tell', async () => {
    const { quitting, working, ask } = setup({ own: 0, others: [] });
    working.mockRejectedValueOnce(new Error('no answer')).mockReturnValueOnce(new Promise(() => {}));
    await quitting.want();
    const slow = quitting.want();
    await vi.advanceTimersByTimeAsync(3_000);
    await slow;
    expect(ask.mock.calls.map(([now]) => now)).toEqual([null, null]);
  });

  it('stays open for something that is not saved', async () => {
    const { quitting, mayLeave, quit } = setup({ own: 0, others: [] });
    mayLeave.mockResolvedValue(false);
    await quitting.want();
    expect(quit).not.toHaveBeenCalled();
  });

  it('asks once, however often Cmd+Q is pressed', async () => {
    const { quitting, ask } = setup({ own: 1, others: [] });
    ask.mockImplementation(untilTakenAway);
    void quitting.want();
    await vi.advanceTimersByTimeAsync(0);
    await quitting.want();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('never holds up a shutdown, also not with a question that is open', async () => {
    const before = setup({ own: 1, others: ['PC'] });
    before.quitting.systemEnds();
    await before.quitting.want();
    expect(before.ask).not.toHaveBeenCalled();
    expect(before.quit).toHaveBeenCalledTimes(1);

    const during = setup({ own: 1, others: [] });
    during.ask.mockImplementation(untilTakenAway);
    const wanted = during.quitting.want();
    await vi.advanceTimersByTimeAsync(0);
    during.quitting.systemEnds();
    await wanted;
    expect(during.quit).toHaveBeenCalledTimes(1);

    const slow = setup({ own: 1, others: [] });
    slow.working.mockReturnValue(new Promise(() => {}));
    const waiting = slow.quitting.want();
    slow.quitting.systemEnds();
    await waiting;
    expect(slow.quit).toHaveBeenCalledTimes(1);
  });

  it('asks again when the shutdown was called off', async () => {
    const { quitting, ask } = setup({ own: 1, others: [] });
    quitting.systemEnds();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await quitting.want();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
