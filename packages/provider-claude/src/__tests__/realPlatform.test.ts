import { afterEach, beforeEach, expect, it } from 'vitest';
import { createPlatform } from '@orc/platform';
import type { ProcessChange } from '@orc/contracts';
import { createClaudeProvider } from '../provider.ts';
import { isAlive } from './platform.ts';
import { createBench, doneOf, until, type Bench } from './setup.ts';

// The other tests use a small stand-in. This one makes sure that the real Platform fits as well.
let bench: Bench;
beforeEach(() => void (bench = createBench()));
afterEach(() => bench.cleanUp());

it('runs and stops turns through the real Platform', async () => {
  const platform = createPlatform({ dataDir: bench.dir });
  const changes: ProcessChange[] = [];
  const unsubscribe = platform.onProcess(change => changes.push(change));
  const provider = createClaudeProvider({ commandSandbox: false })({ platform, program: async () => bench.program, scratchDir: bench.dir, checkCommand: () => null, isHarmless: () => false, log: () => {} });
  const run = async () => {
    const events = [];
    for await (const event of provider.run(bench.request(), async () => 'deny')) events.push(event);
    return doneOf(events);
  };

  expect(await run()).toMatchObject({ outcome: 'ok', text: 'All done' });
  expect(changes.map(({ change }) => change)).toEqual(['started', 'exited']);
  expect(changes[0]).toMatchObject({ owner: { kind: 'claude', accountId: 'acc', turnId: 'turn' } });

  bench.fake('hang+ignore-eof+grandchild');
  const running = run();
  await until(() => bench.seen('prompt').length === 2, 30_000);
  bench.stop.abort();
  expect((await running).outcome).toBe('interrupted');
  // Not the pid of the first turn: Windows can have given it to another program by now.
  expect([bench.seen('pid')[1], ...bench.seen('grandchild')].filter(isAlive)).toEqual([]);
  unsubscribe();
}, 60_000);
