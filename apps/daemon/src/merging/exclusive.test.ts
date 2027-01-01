import { expect, it } from 'vitest';
import { createExclusive } from './exclusive.ts';

const soon = async (job: Promise<void>): Promise<boolean> => Promise.race([job.then(() => true), new Promise<boolean>(resolve => setTimeout(resolve, 20, false))]);

it('lets the merges under way go first, but not those that come later', async () => {
  const exclusive = createExclusive();
  const { signal } = new AbortController();
  expect(await soon(exclusive.turn(signal))).toBe(true);
  const [first, second] = [exclusive.merging(), exclusive.merging()];
  const check = exclusive.turn(signal);
  first();
  expect(await soon(check)).toBe(false);
  exclusive.merging();
  second();
  expect(await soon(check)).toBe(true);
});

it('does not keep a check that was stopped', async () => {
  const exclusive = createExclusive();
  const stop = new AbortController();
  exclusive.merging();
  const check = exclusive.turn(stop.signal);
  stop.abort();
  expect(await soon(check)).toBe(true);
});
