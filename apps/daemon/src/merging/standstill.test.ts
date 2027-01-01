import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, OrcError, type HoldRecord, type Id } from '@orc/contracts';
import { boardAnswer } from '../team/answers.ts';
import type { Timing } from './jobs.ts';
import { MAX_SETBACKS } from './setbacks.ts';
import { configOf, FILES, GATE, PROJECT, startMergeBench, type MergeBench, type RunOptions } from './testing/merge-bench.ts';
import { duringRound, good, hold, holdsOf, inReview as startRound, roundsOf } from './testing/round-bench.ts';

// A check or a merge that stands still always says why, and goes on by itself or asks the owner.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

/** Long enough to see that it waits, short enough for a test. */
const QUICK: Partial<Timing> = { tickMs: 50, retryMs: [1_000] };
const AT_ONCE: Partial<Timing> = { tickMs: 50, retryMs: [50] };
const start = async (options: NonNullable<Parameters<typeof startMergeBench>[1]>, files = FILES): Promise<void> => {
  bench = await startMergeBench(files, options);
};
const inReview = async (...args: Parameters<typeof startRound>): Promise<Id[]> => {
  const round = await startRound(...args);
  bench = round.bench;
  return round.ids;
};
const gateFails = (): OrcError => new OrcError('internal', 'Git could not run "git rev-parse"');
/** Every reason of this kind that the task has had. */
const blocks = (id: Id): HoldRecord[] => bench.events('hold.created').map(event => event.payload.hold as HoldRecord).filter(one => one.taskId === id && one.kind === 'base_blocked');
const waits = (id: Id): string[] => bench.events('task.wait').filter(event => event.payload.taskId === id).flatMap(event => event.payload.reasons.map(({ text }) => text));
const mergedOrder = (): Id[] => bench.events('merge.finished').map(event => event.payload.taskId);
const testsRun = (id: Id): number => bench.store.read.gateRuns({ taskId: id }).filter(run => run.gate === 'test').length;
const onBoard = (id: Id): Record<string, unknown> => {
  const { tasks } = boardAnswer(bench.store.read, PROJECT, 'adviser', Date.now(), { leadSlots: 1, workerSlots: 1, resourceBlock: null });
  return (tasks as Record<string, unknown>[]).find(task => task.id === id)!;
};
const never = <T>(): Promise<T> => new Promise(() => {});

describe('a merge whose last step fails', () => {
  it('is repeated without new gates, and keeps its place before what was approved meanwhile', async () => {
    let failures = 2;
    const ids = (await inReview([good('one'), { ...good('urgent'), priority: 9 }], undefined, {
      timing: QUICK,
      wrapGit: git => ({ ...git, fastForward: async (...args) => (failures-- > 0 ? Promise.reject(gateFails()) : git.fastForward(...args)) }),
    })) as [Id, Id];
    const [first, urgent] = ids;
    bench.approve(first);
    const [held] = await bench.until('the reason', () => holdsOf(bench, first).length > 0 && holdsOf(bench, first));
    expect(held).toMatchObject({ kind: 'base_blocked', expiresAt: expect.any(Number), reason: expect.stringMatching(/^main could not be moved\. Git could not run .* The next try is at /) });
    bench.approve(urgent);
    await bench.until('the other to say what it waits for', () => waits(urgent).some(text => text.startsWith('Merges after "one"')));
    expect(onBoard(urgent)).toMatchObject({ waitsFor: [expect.stringMatching(/^Merges after "one", where something went wrong and the next try is at /)] });
    expect(onBoard(first)).toMatchObject({ waitsFor: ['its hold, see holds'] });
    for (const id of ids) await bench.inState(id, 'merged');
    expect(mergedOrder()).toEqual([first, urgent]);
    expect(blocks(first)).toHaveLength(2);
    // One round for each. What had passed was not run again.
    expect(roundsOf(bench)).toHaveLength(2);
    expect(bench.task(first).setbacks).toEqual({});
  });

  it('asks the owner once after a few tries, lets the others pass, and starts again when told to', async () => {
    let isBroken = true;
    let bad: string | null = null;
    const ids = (await inReview([good('one'), good('two')], undefined, {
      timing: AT_ONCE,
      wrapGit: git => ({
        ...git,
        fastForward: async (...args) => {
          bad ??= args[3];
          return isBroken && args[3] === bad ? Promise.reject(gateFails()) : git.fastForward(...args);
        },
      }),
    })) as [Id, Id];
    bench.approve(ids[0]);
    const last = await bench.until('the owner to be asked', () => holdsOf(bench, ids[0]).find(({ expiresAt }) => expiresAt === null));
    expect(last.reason).toMatch(/This has happened 5 times.*Nothing is lost.*choose "Try the merge again"$/);
    bench.approve(ids[1]);
    await bench.inState(ids[1], 'merged');
    expect(blocks(ids[0])).toHaveLength(MAX_SETBACKS.failed);
    expect(blocks(ids[0]).filter(({ expiresAt }) => expiresAt === null)).toHaveLength(1);
    // The Manager sees it on its board and isn't told, let alone woken.
    expect(bench.messages('lead').filter(text => !text.includes('was merged') && !text.includes('waits for your review'))).toEqual([]);

    // A restart tries once and doesn't begin to count from nothing.
    await bench.reopen({ timing: AT_ONCE, wrapGit: git => ({ ...git, fastForward: async (...args) => (isBroken ? Promise.reject(gateFails()) : git.fastForward(...args)) }) });
    await bench.until('the owner to be asked again', () => holdsOf(bench, ids[0]).some(({ expiresAt }) => expiresAt === null));
    expect(blocks(ids[0])).toHaveLength(MAX_SETBACKS.failed + 1);

    isBroken = false;
    bench.store.tx(w => bench.merging.retry(w, ids[0], Date.now()));
    expect(bench.task(ids[0]).setbacks).toEqual({});
    await bench.inState(ids[0], 'merged');
  });

  it('goes on after the end could not be stored, and says why until then', async () => {
    let failures = 0;
    await start({
      timing: QUICK,
      wrapStore: store => ({
        ...store,
        tx: change => {
          if (failures === 0) return store.tx(change);
          failures--;
          throw new Error('database or disk is full');
        },
      }),
      wrapGit: git => ({
        ...git,
        fastForward: async (...args) => {
          const result = await git.fastForward(...args);
          if (!mergedOrder().length && !blocks(id).length) failures = 2;
          return result;
        },
      }),
    });
    let id = '' as Id;
    id = await bench.submit(good('one'));
    await bench.inState(id, 'merged');
    expect(blocks(id)).toMatchObject([{ reason: expect.stringMatching(/^The merge broke off\. Something unexpected happened/) }]);
    expect(mergedOrder()).toEqual([id]);
    expect(testsRun(id)).toBe(1);
  });
});

describe('a job that ends without a word', () => {
  it('of a check is noticed, explained and repeated without the gates that have passed', async () => {
    let failures = 2;
    await start({
      policy: 'manual',
      timing: QUICK,
      wrapStore: store => ({
        ...store,
        // The very step that stores the result.
        tx: change =>
          store.tx(w =>
            change(
              new Proxy(w, {
                get: (target, name, self) => {
                  if (name === 'applyTransition' && failures > 0 && target.tasks({ states: ['verifying'] }).length > 0) return () => { failures--; throw new Error('disk I/O error'); };
                  return Reflect.get(target, name, self);
                },
              }),
            ),
          ),
      }),
    });
    const id = await bench.submit(good('one'));
    await bench.until('the reason', () => waits(id)[0]);
    expect(onBoard(id)).toMatchObject({ state: 'verifying', waitsFor: [expect.stringMatching(/^The check broke off\. .* The next try is at /)] });
    await bench.inState(id, 'review');
    expect(testsRun(id)).toBe(1);
    expect(bench.task(id)).toMatchObject({ wait: [], setbacks: {} });
  });

  it('of a merge is explained as well', async () => {
    let isArmed = false;
    const ids = (await inReview([good('one')], undefined, {
      timing: QUICK,
      wrapGates: gates => ({
        ...gates,
        run: async (...args) => {
          // Nobody has stopped it, and still it says so.
          if (!isArmed) return gates.run(...args);
          isArmed = false;
          return { status: 'aborted', exitCode: null, tail: '' };
        },
      }),
    })) as [Id];
    isArmed = true;
    bench.approve(ids[0]);
    await bench.inState(ids[0], 'merged');
    expect(blocks(ids[0])).toMatchObject([{ reason: expect.stringMatching(/^The merge ended without a result\. The next try is at /) }]);
  });
});

describe('a job that never ends', () => {
  const PATIENCE: Partial<Timing> = { tickMs: 50, quietMs: 5_000, graceMs: 0, stopMs: 300, retryMs: [200] };
  const SHORT = { ...FILES, [CONFIG_FILE]: configOf({ gates: [{ ...GATE, timeoutSec: 3 }] }) };
  const hangs = (isHanging: (run: number) => boolean): RunOptions => {
    let runs = 0;
    return { wrapGates: gates => ({ ...gates, run: async (...args) => (isHanging(++runs) ? never() : gates.run(...args)) }) };
  };

  it('is given up, gives its slot back and is started again', async () => {
    await start({ policy: 'manual', timing: PATIENCE, limits: () => ({ leadSlots: 1, workerSlots: 1, resourceBlock: null }), ...hangs(run => run === 1) }, SHORT);
    const id = await bench.submit(good('one'));
    await bench.inState(id, 'review');
    expect(waits(id).filter(text => text.includes('Nothing has moved'))).toEqual([expect.stringMatching(/so it was stopped\. Its last step: the gate "test"\. The next try is at /)]);
    expect(bench.store.read.gateRuns({ taskId: id }).filter(run => run.gate === 'test').map(run => run.status)).toEqual(['aborted', 'passed']);
  });

  it('goes to the owner when it hangs again and again', async () => {
    await start({ policy: 'manual', timing: PATIENCE, ...hangs(() => true) }, SHORT);
    const id = await bench.submit(good('one'));
    expect(await bench.inState(id, 'needs_owner')).toMatchObject({ lastError: expect.stringMatching(/^Nothing has moved.*This has happened 3 times/) });
    expect(testsRun(id)).toBe(MAX_SETBACKS.hung);
    expect(bench.messages('lead')).toHaveLength(1);
  });

  it('does not keep the merges after it, in the middle of its last step', async () => {
    let calls = 0;
    await start({ timing: PATIENCE, wrapGit: git => ({ ...git, fastForward: async (...args) => (++calls === 1 ? never() : git.fastForward(...args)) }) });
    const ids = [await bench.submit(good('one')), await bench.submit(good('two'))];
    for (const id of ids) await bench.inState(id, 'merged');
    expect(blocks(mergedOrder()[0]!)).toMatchObject([{ reason: expect.stringContaining('Nothing has moved') }]);
  });

  it('that looks at the checkout of the owner keeps nobody else', async () => {
    let isHanging = false;
    await start({ timing: { ...PATIENCE, quietMs: 60_000 }, wrapGit: git => ({ ...git, status: async dir => (isHanging && dir.endsWith('repo') ? never() : git.status(dir)) }) });
    writeFileSync(path.join(bench.repo, 'one.txt'), 'Not committed');
    const id = await bench.submit(good('one'));
    await bench.until('the hold', () => holdsOf(bench, id)[0]);
    isHanging = true;
    await bench.inState(await bench.submit(good('two')), 'merged');
  });
});

it('goes on after the owner has cleared up, also when the hold could not be released at first', async () => {
  let failures = 1;
  await start({
    timing: QUICK,
    wrapStore: store => ({
      ...store,
      tx: change =>
        store.tx(w =>
          change(
            new Proxy(w, {
              get: (target, name, self) => {
                if (name === 'releaseHold' && failures > 0) return () => { failures--; throw new Error('disk I/O error'); };
                return Reflect.get(target, name, self);
              },
            }),
          ),
        ),
    }),
  });
  writeFileSync(path.join(bench.repo, 'one.txt'), 'Not committed');
  const id = await bench.submit(good('one'));
  await bench.until('the hold', () => holdsOf(bench, id)[0]);
  rmSync(path.join(bench.repo, 'one.txt'));
  await bench.inState(id, 'merged');
  expect(failures).toBe(0);
  expect(blocks(id)).toHaveLength(1);
});

describe('what a task waits for', () => {
  it('is the owner, when the approval is missing, and the Manager sees that without a message', async () => {
    const [id] = (await inReview([good('secret')], { [CONFIG_FILE]: configOf({ protectedPaths: ['secret.txt'] }) })) as [Id];
    bench.policy('lead');
    bench.store.tx(w => {
      w.updateProject(PROJECT, { leadReviews: true });
      bench.merging.review.recommend(w, w.task(id)!, w.task(id)!.headSha!, 'Fine', Date.now());
    });
    const told = bench.messages('lead').length;
    await bench.until('the request', () => bench.store.read.pendingApprovals({ taskId: id })[0]);
    await bench.until('the end of the round', () => bench.store.read.runningGateRuns().length === 0);
    expect(onBoard(id)).toMatchObject({ state: 'merging', waitsFor: ["the owner's approval of the merge"] });
    expect(bench.messages('lead')).toHaveLength(told);
    // Waiting for the owner is no setback, however long it takes.
    expect([blocks(id), bench.task(id).setbacks]).toEqual([[], {}]);
  });

  it('is the Manager and not the owner, while a request of its agent is with the Manager', async () => {
    const [id] = (await inReview([good('one')])) as [Id];
    const at = Date.now();
    bench.store.tx(w => {
      w.createAccount({ id: 'acc', alias: 'Claude', provider: 'claude', auth: 'subscription', homeDir: bench.dir, sandbox: 'ready', createdAt: at });
      w.createSession({ id: 'session', projectId: PROJECT, taskId: id, role: 'backend', accountId: 'acc', title: 'One', createdAt: at });
      w.startTurn({ id: 'turn', sessionId: 'session', prompt: 'x', startedAt: at, messageIds: [] });
      const detail = { kind: 'command', command: 'run "$X"', cwd: null, canRemember: false, danger: { why: 'unknown_target', target: '$X', isCertain: false } } as const;
      w.createApproval({ id: 'request', projectId: PROJECT, turnId: 'turn', taskId: id, title: 'Run it', detail, lead: { did: 'asked', reason: null }, createdAt: at });
    });
    bench.approve(id);
    expect(onBoard(id)).toMatchObject({ state: 'merging', waitsFor: ['the answer of the Manager to a request of its agent'] });
    bench.store.tx(w => w.leaveApproval('request', { did: 'passed_on', reason: null }, at + 60_000));
    expect(onBoard(id)).toMatchObject({ state: 'merging', waitsFor: ['the answer of the owner to a request of its agent'] });
    bench.store.tx(w => w.resolveApproval('request', 'expired', Date.now()));
    bench.merging.kick();
    await bench.inState(id, 'merged');
    expect([blocks(id), bench.events('hold.created')]).toEqual([[], []]);
  });

  it('is the merge before it, by name, and then it joins the next round', async () => {
    let late: Id;
    const ids = (await inReview([good('one'), good('two')], undefined, duringRound(async () => {
      bench.approve(late);
      await bench.until('the reason', () => waits(late).length > 0);
      expect(onBoard(late)).toMatchObject({ waitsFor: ['Merges in the next round, after "one"'] });
      expect(onBoard(ids[0])).toMatchObject({ doing: 'test' });
    }))) as [Id, Id];
    late = ids[1];
    bench.approve(ids[0]);
    for (const id of ids) await bench.inState(id, 'merged');
    expect(mergedOrder()).toEqual(ids);
  });

  it('is an exclusive gate of another program, but not for ever', async () => {
    const files = { ...FILES, [CONFIG_FILE]: configOf({ gates: [{ ...GATE, exclusive: true, timeoutSec: 2 }] }) };
    await start({ policy: 'manual', idle: true, timing: { tickMs: 50, graceMs: 2_000, stopMs: 5_000, retryMs: [200] } }, files);
    // As `packages/gates/src/lock.ts` takes it.
    const other = new DatabaseSync(path.join(bench.dir, 'exclusive.lock'));
    other.exec('BEGIN EXCLUSIVE');
    await bench.start();
    const id = await bench.submit(good('one'));
    await bench.until('the reason', () => waits(id).some(text => text.startsWith('Waits for an exclusive gate of somebody else')));
    expect(onBoard(id)).toMatchObject({ waitsFor: [expect.stringContaining('exclusive gate')] });
    await bench.until('it to be given up', () => waits(id).some(text => text.includes('waiting for another exclusive gate before "test"')));
    other.close();
    await bench.inState(id, 'review');
  });

  it('is a hold that came at the last moment, and after it the merge is first and needs no gates', async () => {
    let one: Id | null = null;
    let isHeld = false;
    const ids = (await inReview([good('one'), { ...good('urgent'), priority: 9 }], undefined, {
      timing: QUICK,
      wrapGates: gates => ({
        ...gates,
        run: async (...args) => {
          const result = await gates.run(...args);
          if (one !== null && !isHeld) hold(bench, one, 'owner_testing');
          isHeld ||= one !== null;
          return result;
        },
      }),
    })) as [Id, Id];
    const [first] = ids;
    one = first;
    bench.approve(first);
    await bench.until('the end of the round', () => bench.store.read.runningGateRuns().length === 0 && holdsOf(bench, first).length === 1);
    bench.store.tx(w => {
      bench.merging.review.approve(w, ids[1], w.task(ids[1])!.headSha!, Date.now());
      for (const { id } of holdsOf(bench, first)) w.releaseHold(id, Date.now());
    });
    for (const id of ids) await bench.inState(id, 'merged');
    expect(mergedOrder()).toEqual(ids);
    expect([blocks(first), testsRun(first)]).toEqual([[], 2]);
  });
});

it('stops and tells the owner when the base branch moves during every round', async () => {
  const clock = { ahead: 0 };
  let isMoving = true;
  await start({
    idle: true,
    timing: AT_ONCE,
    clock: () => Date.now() + clock.ahead,
    wrapGates: gates => ({
      ...gates,
      run: async (...args) => {
        if (isMoving && bench.store.read.gateRun(args[1].gateRunId)?.phase === 'merge') await bench.commit({ [`owner-${crypto.randomUUID()}.txt`]: 'x' });
        return gates.run(...args);
      },
    }),
  });
  const id = await bench.submit(good('one'));
  await bench.commit({ 'theirs.txt': 'x' });
  await bench.start();
  await bench.until('the first pause', () => blocks(id).length === 1);
  // It runs out.
  clock.ahead = 11 * 60_000;
  const last = await bench.until('the owner to be asked', () => blocks(id)[1]);
  expect(last).toMatchObject({ expiresAt: null, reason: expect.stringContaining('This has happened 2 times') });
  expect(roundsOf(bench)).toHaveLength(6);
  isMoving = false;
  bench.store.tx(w => bench.merging.retry(w, id, Date.now() + clock.ahead));
  await bench.inState(id, 'merged');
});

it('leaves no task without a job or a reason after a restart', async () => {
  const ids = (await inReview([good('one'), good('two'), good('three')])) as [Id, Id, Id];
  await bench.merging.stop();
  ids.forEach(bench.approve);
  const checked = await bench.submit(good('four'));
  hold(bench, ids[1], 'owner_testing');
  await bench.reopen();
  const isExplained = (id: Id): boolean => {
    const { doing, waitsFor } = onBoard(id);
    return doing !== undefined || (waitsFor as string[] | undefined)?.length! > 0;
  };
  for (const id of [...ids, checked]) if (['verifying', 'merging'].includes(bench.task(id).state)) expect(isExplained(id)).toBe(true);
  for (const id of [ids[0], ids[2]]) await bench.inState(id, 'merged');
  await bench.inState(checked, 'review');
  expect(onBoard(ids[1])).toMatchObject({ state: 'merging', waitsFor: ['its hold, see holds'] });
});
