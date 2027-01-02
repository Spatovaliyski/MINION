import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CONFIG_FILE, REVIEWER_ROLE } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { idle, manager, say, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';
import { configOf, FILES } from './testing/merge-bench.ts';

// The whole app over HTTP with simulated agents, and real gates and merges.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

/** Approves whatever waits for a review, as the Manager does after it has looked at it. */
const approving = () => {
  const seen = new Set<string>();
  return manager({
    type: 'next',
    steps: () => {
      const task = bench.tasks().find(({ state, headSha }) => state === 'review' && !seen.has(headSha!));
      if (!task) return [say('Waiting')];
      seen.add(task.headSha!);
      return [{ type: 'mcp', tool: 'approve_task', input: { taskId: task.id, headSha: task.headSha, note: 'Good work' } }];
    },
  });
};
const commitAll = async (): Promise<void> => {
  await bench.git('config', 'core.autocrlf', 'false');
  await bench.commit({ ...FILES, [CONFIG_FILE]: configOf() });
};

it('goes from a task to the base branch, and the next task starts from there', async () => {
  let made = 0;
  bench = await startTeam([approving(), worker({ type: 'next', steps: () => [write(`file-${++made}.txt`), submit()] })]);
  await commitAll();
  const first = await bench.addTask({ title: 'First' });
  const second = await bench.addTask({ title: 'Second', dependsOn: [first] });
  const approval = await bench.until('the request', () => bench.app.store.read.pendingApprovals({ taskId: first })[0], 60_000);
  expect(approval.detail).toMatchObject({ kind: 'merge', headSha: bench.task(first).headSha, recommendation: 'Good work' });
  await bench.browser.call('decideApproval', { params: { id: approval.id }, body: { decision: 'allow', headSha: bench.task(first).headSha! } });
  await bench.until('the merge', () => bench.task(first).state === 'merged', 60_000);
  expect(existsSync(path.join(bench.repo, 'file-1.txt'))).toBe(true);

  // An owner who is faster than the Manager takes the review from it, and it would not be woken at all.
  await bench.until('the second to be reviewed', () => bench.app.store.read.pendingApprovals({ taskId: second })[0], 60_000);
  expect(existsSync(path.join(bench.task(second).worktree!, 'file-1.txt'))).toBe(true);
  await bench.browser.call('taskAction', { params: { id: second }, body: { action: 'approve_merge', headSha: bench.task(second).headSha! } });
  await bench.until('the second merge', () => bench.task(second).state === 'merged', 60_000);
  // It read of the first merge when it was woken for the second review. The last one is no reason to wake it.
  expect(bench.prompts(/was merged into main[^]*Tasks that waited for it start by themselves\./)).toHaveLength(1);
  expect(bench.app.store.read.pendingMessages(bench.projectId, 'lead')).toMatchObject([{ body: expect.stringContaining('was merged into main'), wakes: false }]);
  expect(await bench.git('status', '--porcelain')).toBe('');

  const [run] = bench.app.store.read.gateRuns({ taskId: first }).filter(({ gate }) => gate === 'test');
  const log = await bench.browser.call('gateRunLog', { params: { id: run!.id }, query: { tail: 50 } });
  expect(log.lines.join('\n')).toContain('all good');
});

it('needs no more turns for a goal than there is something to do', async () => {
  const create = (title: string, role: string, dependsOn: string[] = []): FakeStep => ({
    type: 'mcp', tool: 'create_task', input: { title, brief: 'Write it', acceptance: 'It is there', role, dependsOn }, saveAs: title, required: true,
  });
  const idOf = (saved: unknown): string => (saved as { id: string }).id;
  const task = (title: string) => bench.tasks().find(other => other.title === title);
  const lead = manager({
    type: 'next',
    steps: () => {
      if (bench.tasks().length === 0) return [create('One', 'backend'), create('Two', 'frontend'), { type: 'next', steps: ({ saved }) => [create('Three', 'backend', [idOf(saved.get('One')), idOf(saved.get('Two'))])] }];
      return [say('Nothing to do')];
    },
  });
  const reviewer: FakeScript = {
    name: 'reviewer',
    match: { role: 'reviewer' },
    steps: [{
      type: 'next',
      steps: ({ request }) => {
        const { id, title, correctivePasses } = bench.tasks().find(task => request.prompt.includes(`Judge the change of task ${task.id},`))!;
        const isBad = title === 'Two' && correctivePasses === 0;
        return [
          { type: 'mcp', tool: 'get_diff', input: { taskId: id }, required: true },
          { type: 'mcp', tool: 'give_verdict', input: { verdict: isBad ? 'fix' : 'good', reason: isBad ? 'Not like this' : 'Fine' }, required: true },
        ];
      },
    }],
  };
  const turnsOf = (isOne: (role: string, taskId: string | null) => boolean) =>
    bench.events('turn.started').filter(event => event.type === 'turn.started' && isOne(bench.app.store.read.session(event.sessionId!)!.role, event.payload.taskId)).length;
  /** The Manager has nothing more to do about what was merged. Otherwise a needless turn could hide in the next review. */
  const heardOf = (title: string) =>
    bench.until(`the end of ${title}`, () => {
      const { read } = bench.app.store;
      return task(title)?.state === 'merged' && !read.pendingMessages(bench.projectId, 'lead').some(({ wakes }) => wakes) && !read.runningTurn(bench.sessionId());
    });
  bench = await startTeam([
    lead,
    reviewer,
    worker({
      type: 'next',
      steps: async ({ request }) => {
        const { title, correctivePasses } = bench.tasks().find(({ worktree }) => worktree === request.cwd)!;
        if (title === 'Two') await heardOf('One');
        if (title === 'Three') await heardOf('Two');
        return [write(`${title}.txt`, `Round ${correctivePasses}\n`), submit()];
      },
    }),
  ]);
  await bench.git('config', 'core.autocrlf', 'false');
  await bench.commit({ [CONFIG_FILE]: configOf({ gates: [{ name: 'test', run: 'node -e 0' }] }) });
  await bench.say('Build all of it');
  for (const title of ['One', 'Two', 'Three']) {
    const approval = await bench.until(`the request to merge ${title}`, () => task(title) && bench.app.store.read.pendingApprovals({ taskId: task(title)!.id })[0]);
    await bench.browser.call('decideApproval', { params: { id: approval.id }, body: { decision: 'allow', headSha: task(title)!.headSha! } });
    await heardOf(title);
  }
  expect(bench.prompts(/None of your tasks was open any more after that/)).toHaveLength(1);
  // The Manager: the plan and the last word. The workers: one for each task, and the correction. A review for each of those.
  expect({ manager: turnsOf(role => role === 'lead'), reviews: turnsOf(role => role === REVIEWER_ROLE), workers: turnsOf((_, taskId) => taskId !== null) }).toEqual({ manager: 2, reviews: 4, workers: 4 });

  // The owner is told of the goal once, and only after the Manager's last word about it.
  const goalDone = () => bench.events('project.updated').flatMap(event => (event.type === 'project.updated' && event.payload.project.doneGoalId !== null ? [{ seq: event.seq, goalId: event.payload.project.doneGoalId }] : []));
  const [done] = await bench.until('the goal to be done', () => goalDone().length > 0 && goalDone());
  expect(bench.app.store.read.message(done!.goalId)?.body).toBe('Build all of it');
  const lastWord = bench.events('turn.ended').findLast(event => event.sessionId === bench.sessionId())!;
  expect(done!.seq).toBeGreaterThan(lastWord.seq);

  // The pages show the plan of the goal, and hear at once that another one has begun.
  const goalOf = () => bench.app.store.read.projectView(bench.projectId)!.goalId;
  const before = goalOf();
  expect(bench.app.store.read.tasks({ projectId: bench.projectId }).map(({ id }) => bench.app.store.read.taskView(id)!.goalId)).toEqual([before, before, before]);
  await bench.say('And now something else');
  expect(goalOf()).not.toBe(before);
  const update = bench.events('project.updated').at(-1)!;
  expect(update.type === 'project.updated' && update.payload.project.goalId).toBe(goalOf());
});

it('tells the worker what broke, takes its correction, and lets the owner stop a check', async () => {
  let pass = 0;
  bench = await startTeam([approving(), worker({ type: 'next', steps: () => (++pass === 1 ? [write('broken.txt'), submit()] : idle) })]);
  await commitAll();
  await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: 'auto' } });
  const id = await bench.addTask();
  await bench.until('the correction', () => pass === 2 && bench.task(id).state === 'running', 60_000);
  expect(bench.prompts(/broken\.txt must not exist/)).toHaveLength(1);
  expect(await bench.git('ls-tree', '--name-only', 'main')).not.toContain('broken.txt');
});

it('stops a check with the Stop of the owner, and closes in the middle of one without losing it', async () => {
  bench = await startTeam([approving(), worker(write('a.txt'), submit())]);
  await commitAll();
  await bench.commit({ 'check.cjs': `setTimeout(() => {}, require('fs').existsSync(${JSON.stringify(path.join(bench.dir, 'go'))}) ? 0 : 60000);` });
  await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: 'auto' } });
  const id = await bench.addTask();
  const inGate = () => bench.until('the gate', () => bench.app.store.read.runningGateRuns().find(({ gate }) => gate === 'test'), 60_000);
  await inGate();
  const session = bench.app.store.read.openTaskSession(id)!;
  await bench.browser.call('interruptSession', { params: { id: session.id } } as never);
  await bench.until('the gate to end', () => bench.app.store.read.runningGateRuns().length === 0);
  const [hold] = bench.app.store.read.activeHolds({ taskId: id }, Date.now());
  expect(hold).toMatchObject({ kind: 'owner_paused' });
  await bench.browser.call('releaseHold', { params: { id: hold!.id } } as never);
  await inGate();
  await (await import('node:fs/promises')).writeFile(path.join(bench.dir, 'go'), '');
  await bench.restart();
  await bench.until('the merge', () => bench.task(id).state === 'merged', 60_000);
});
