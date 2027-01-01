import { expect, it } from 'vitest';
import { createExclusive } from './exclusive.ts';

const soon = async (job: Promise<void>): Promise<boolean> => Promise.race([job.then(() => true), new Promise<boolean>(resolve => setTimeout(resolve, 20, false))]);

it('lets the merges under way go first, but not those that come later', async () => {
  const exclusive = createExclusive();
  const { signal } = new AbortController();
  expect(await soon(exclusive.turn(signal))).toBe(true);
  const [first, second] = [exclusive.merging(signal), exclusive.merging(signal)];
  const check = exclusive.turn(signal);
  first();
  expect(await soon(check)).toBe(false);
  exclusive.merging(signal);
  second();
  expect(await soon(check)).toBe(true);
});

it('does not keep a check that was stopped', async () => {
  const exclusive = createExclusive();
  const stop = new AbortController();
  exclusive.merging(new AbortController().signal);
  const check = exclusive.turn(stop.signal);
  stop.abort();
  expect(await soon(check)).toBe(true);
});

it('does not let a merge that was stopped keep a check, also when it never ends', async () => {
  const exclusive = createExclusive();
  const stop = new AbortController();
  exclusive.merging(stop.signal);
  const check = exclusive.turn(new AbortController().signal);
  expect([exclusive.isTaken(), await soon(check)]).toEqual([true, false]);
  stop.abort();
  expect(await soon(check)).toBe(true);
  expect(exclusive.isTaken()).toBe(false);
});
