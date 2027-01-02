import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKeepAwake } from './awake.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('keeps a Mac awake with -s while it waits and with -i while it works, and never leaves a gap', () => {
  const said: string[] = [];
  const keepAwake = createKeepAwake({
    helper: null,
    onProblem: vi.fn(),
    start: (exe, args) => {
      said.push(`${exe} ${args.join(' ')}`);
      return { kill: () => said.push(`end ${args[0]}`) };
    },
  });
  const run = (flag: string) => `/usr/bin/caffeinate ${flag} -w ${process.pid}`;

  const waiting = keepAwake({ onlyOnMains: true });
  expect(said.splice(0)).toEqual([run('-s')]);
  const working = keepAwake();
  const another = keepAwake();
  expect(said.splice(0)).toEqual([run('-i'), 'end -s']);
  working();
  working();
  expect(said).toEqual([]);
  another();
  expect(said.splice(0)).toEqual([run('-s'), 'end -i']);
  waiting();
  expect(said).toEqual(['end -s']);
});

it('has Windows look again and again whether it is still on mains power while it waits', () => {
  const setAwake = vi.fn(async () => {});
  const keepAwake = createKeepAwake({ helper: { setAwake }, onProblem: vi.fn() });

  const waiting = keepAwake({ onlyOnMains: true });
  vi.advanceTimersByTime(60_000);
  const working = keepAwake();
  vi.advanceTimersByTime(300_000);
  working();
  waiting();
  vi.advanceTimersByTime(300_000);

  expect(setAwake.mock.calls).toEqual([['mains'], ['mains'], ['on'], ['mains'], ['off']]);
});
