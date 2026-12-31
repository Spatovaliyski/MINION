/** Several tasks of one project that get approved at the same moment. */
import type { HoldKind, Id } from '@orc/contracts';
import { openHold } from '../../tasks/holds.ts';
import { FILES, PROJECT, startMergeBench, type MergeBench, type RunOptions, type SubmitInput } from './merge-bench.ts';

export interface RoundBench {
  bench: MergeBench;
  ids: Id[];
}

/** The last one that was started. Its own checks run before a test gets it. */
let current: MergeBench;

/** Tasks that wait for their approval. The owner has committed `theirs` since, so each needs a real merge. */
export const inReview = async (inputs: SubmitInput[], theirs: Record<string, string> = { 'theirs.txt': 'x' }, options: RunOptions = {}): Promise<RoundBench> => {
  const bench = await startMergeBench(FILES, { policy: 'manual', ...options });
  current = bench;
  const ids: Id[] = [];
  for (const input of inputs) ids.push(await bench.submit(input));
  for (const id of ids) await bench.inState(id, 'review');
  await bench.commit(theirs);
  return { bench, ids };
};

export const good = (name: string): SubmitInput => ({ title: name, files: { [`${name}.txt`]: name } });

/** The commits that the gates ran on after an approval, one for each round. */
export const roundsOf = (bench: MergeBench): string[] =>
  bench.events('gate.started').map(event => event.payload.run).filter(run => run.phase === 'merge' && run.gate === 'test').map(run => run.sha);

export const holdsOf = (bench: MergeBench, id: Id) => bench.store.read.activeHolds({ taskId: id }, Date.now()).filter(hold => hold.taskId === id);

/** Set by the owner for this task alone. */
export const hold = (bench: MergeBench, id: Id, kind: Extract<HoldKind, 'owner_paused' | 'owner_testing'>): void =>
  bench.store.tx(w => openHold(w, { id: crypto.randomUUID(), projectId: PROJECT, taskId: id, questionId: null, kind, createdBy: 'owner', reason: 'Wait', expiresAt: Date.now() + 3_600_000, createdAt: Date.now() }));

/** Runs once, when a gate starts after the approvals. */
export const duringRound = (job: () => Promise<unknown> | void): RunOptions => {
  let isDone = false;
  return {
    wrapGates: gates => ({
      ...gates,
      run: async (...args) => {
        if (!isDone && current.store.read.gateRun(args[1].gateRunId)?.phase === 'merge') {
          isDone = true;
          await job();
        }
        return gates.run(...args);
      },
    }),
  };
};
