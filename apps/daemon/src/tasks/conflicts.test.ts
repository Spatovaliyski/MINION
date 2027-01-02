import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id, MergePolicy } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { idle, manager, say, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

// What keeps two tasks from doing the same work twice: the newest base branch, its conflicts, and who hears of them.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const LINES = 'one\ntwo\nthree\n';
const start = async (scripts: FakeScript[], policy: MergePolicy = 'auto'): Promise<void> => {
  bench = await startTeam([manager(...idle), ...scripts]);
  await bench.commit({ 'minion.json': JSON.stringify({ gates: [{ name: 'test', run: 'node --version' }] }), 'shared.txt': LINES });
  await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: policy } });
};
/** The same worker in each of its turns, with the next of these steps. Waits for `gate` first. */
const turns = (role: string, ...all: FakeStep[][]): FakeScript => {
  let turn = 0;
  return { ...worker({ type: 'next', steps: () => all[Math.min(turn++, all.length - 1)]! }), match: { role: 'worker', instructions: new RegExp(`Rules of ${role}`) } };
};
const until = (isOpen: () => boolean): FakeStep => ({ type: 'next', steps: () => (isOpen() ? [] : [{ type: 'delay', ms: 50 }, until(isOpen)]) });
const shown = (file: string) => bench.git('show', `HEAD:${file}`).then(text => text.trim());
const told = (id: Id, match: RegExp) => bench.app.store.read.taskDetail(id)!.messages.filter(({ body }) => match.test(body));
const has = (id: Id, text: string): boolean => {
  const file = path.join(bench.task(id).worktree ?? '', 'shared.txt');
  return bench.task(id).worktree !== null && existsSync(file) && readFileSync(file, 'utf8').includes(text);
};
const hasOpenMerge = (id: Id): boolean => {
  const [, folder = ''] = /^gitdir: (.+)/.exec(readFileSync(path.join(bench.task(id).worktree!, '.git'), 'utf8')) ?? [];
  return existsSync(path.join(folder.trim(), 'MERGE_HEAD'));
};
const managerSession = (): Promise<Id> =>
  bench.until('the Manager', () => {
    const found = bench.app.store.read.openLeadSession(bench.projectId);
    return found && bench.app.store.read.runningTurn(found.id) ? found.id : null;
  });
const turnsOf = (id: Id): number => bench.app.store.read.taskDetail(id)!.sessions.reduce((sum, { id: session }) => sum + bench.events('turn.started').filter(event => event.sessionId === session).length, 0);

it('brings the newest base in when work is handed in, and no agent hears of it', async () => {
  let isOpen = false;
  await start([turns('backend', [write('mine.txt'), until(() => isOpen), submit()])]);
  const id = await bench.addTask();
  await bench.inState(id, 'running');
  await bench.commit({ 'theirs.txt': 'x' });
  const base = (await bench.git('rev-parse', 'HEAD')).trim();
  isOpen = true;
  const task = await bench.inState(id, 'merged');
  // It was checked with that commit already, so the merge had nothing left to do.
  expect(task).toMatchObject({ baseSha: base, mergeSha: task.headSha, correctivePasses: 0, conflict: null, bringing: null });
  expect(turnsOf(id)).toBe(1);
  expect(await shown('theirs.txt')).toBe('x');
  expect(task.facts?.files.map(({ path: file }) => file)).toEqual(['mine.txt']);
});

describe('two tasks that change the same lines', () => {
  const resolved = 'one\nboth\nthree\n';

  it('cost one short turn, which knows whose change it was, before any check', async () => {
    let isOpen = false;
    let isMerging = false;
    let second = '';
    await start([turns('frontend', [write('shared.txt', 'one\nfirst\nthree\n'), submit('Renamed the second line. It also did more.')]), turns('backend', [write('shared.txt', 'one\nsecond\nthree\n'), until(() => isOpen), submit()], [{ type: 'next', steps: () => ((isMerging = hasOpenMerge(second)), []) }, write('shared.txt', resolved), submit('Keeps both')])]);
    second = await bench.addTask();
    await bench.until('its change', () => has(second, 'second'));
    const first = await bench.addTask({ role: 'frontend', title: 'The first one' });
    await bench.inState(first, 'merged');
    // It hears of it while it works, without a turn of its own.
    await bench.until('the news', () => told(second, /has landed in main/).length > 0);
    expect(told(second, /has landed in main/)[0]!.body).toMatch(/> - Task .*: The first one - Renamed the second line\.\n> - shared\.txt/);
    isOpen = true;
    const task = await bench.inState(second, 'merged');
    expect(task).toMatchObject({ correctivePasses: 0, conflict: { files: ['shared.txt'], with: [first], isReviewed: false } });
    expect(turnsOf(second)).toBe(2);
    // As the message says. Otherwise its markers would already be in a commit.
    expect(isMerging).toBe(true);
    expect(told(second, /conflicts with the latest main/)[0]!.body).toContain(`> - Task ${first}: The first one`);
    // Nothing was spent on the commit that did not fit.
    expect(bench.app.store.read.gateRuns({ taskId: second }).map(({ sha }) => sha)).not.toContain(task.conflict!.headSha);
    expect(await shown('shared.txt')).toBe(resolved.trim());
    // Who changed nothing of it hears nothing.
    expect(told(first, /landed|conflict/)).toEqual([]);
  });

  it('do so once, however many others change the same lines meanwhile', async () => {
    // As it happened to one task of this project, which met four conflicts in a row.
    let isOpen = false;
    const others = [1, 2, 3, 4];
    await start([
      turns('frontend', ...others.map(number => [write('shared.txt', `one\nother ${number}\nthree\n`), submit()])),
      turns('backend', [write('shared.txt', 'one\nmine\nthree\n'), until(() => isOpen), submit()], [until(() => bench.app.store.read.tasks({ projectId: bench.projectId, states: ['merging'] }).length > 0), write('shared.txt', resolved), submit()]),
    ]);
    const mine = await bench.addTask();
    await bench.until('its change', () => has(mine, 'mine'));
    const ids: Id[] = [];
    for (const _ of others.slice(0, 3)) {
      ids.push(await bench.addTask({ role: 'frontend' }));
      await bench.inState(ids.at(-1)!, 'merged');
    }
    isOpen = true;
    await bench.until('the conflict', () => bench.task(mine).conflict !== null);
    // The last one is ready to merge while the conflict is resolved. It was not there first.
    const last = await bench.addTask({ role: 'frontend' });
    await bench.until('its wait', () => bench.app.store.read.taskView(last)?.wait.some(({ text }) => text.includes('which resolves a conflict in the same files')));
    await bench.inState(mine, 'merged');
    expect(bench.task(mine)).toMatchObject({ conflicts: 1, correctivePasses: 0 });
    expect(turnsOf(mine)).toBe(2);
  });
});

it('shows the Manager only what was resolved, when it had approved the work before', async () => {
  let isOpen = false;
  const script = (role: string, line: string): FakeScript => turns(role, [write(`${role}.txt`), write('shared.txt', `one\n${line}\nthree\n`), submit()], [until(() => isOpen), write('shared.txt', 'one\nboth\nthree\n'), submit()]);
  // It leaves each change to the Manager. Without it its turns would fail, and after three in a row nobody uses the account any more that is also the Manager's.
  const reviewer: FakeScript = { name: 'reviewer', match: { role: 'reviewer' }, steps: [say('Not sure')] };
  await start([script('backend', 'second'), script('frontend', 'first'), reviewer], 'manual');
  const [second, first] = [await bench.addTask(), await bench.addTask({ role: 'frontend' })];
  for (const id of [first, second]) await bench.inState(id, 'review');
  const approve = (id: Id) => bench.browser.call('taskAction', { params: { id }, body: { action: 'approve_merge', headSha: bench.task(id).headSha! } });
  const approved = bench.task(second).headSha!;
  await approve(first);
  await bench.inState(first, 'merged');
  await approve(second);
  await bench.until('the conflict', () => bench.task(second).conflict !== null);
  isOpen = true;
  const task = await bench.inState(second, 'review');
  expect(task.conflict).toMatchObject({ headSha: approved, isReviewed: true });
  const diff = (await bench.call(await managerSession(), 'get_diff', { taskId: second, since: approved })).value;
  expect(JSON.stringify(diff.files)).toContain('shared.txt');
  expect(diff.patch).toContain('+both');
  expect(JSON.stringify(diff)).not.toMatch(/backend\.txt|frontend\.txt|whole diff/);
  expect(bench.app.store.read.taskDetail(second)!.task.facts).toMatchObject({ behind: 0, conflicts: [] });
  const [asked] = await bench.until('the question to the Manager', () => bench.app.store.read.pendingMessages(bench.projectId, 'lead').filter(({ taskId, body }) => taskId === second && /approved before/.test(body)));
  expect(asked?.body ?? bench.prompts(/approved before/)[0]).toContain(approved);
});

it('tells the Manager of other tasks in the same files, and leaves the choice to it', async () => {
  await start([worker(...idle)]);
  const open = await bench.addTask({ title: 'Speed up src/search.ts' });
  await bench.say('Go');
  const session = await managerSession();
  const task = { title: 'T', brief: 'Rename a function in `search.ts`.', acceptance: 'A', role: 'frontend' };
  expect((await bench.call(session, 'create_task', task)).value).toMatchObject({ state: 'ready', sameFiles: [{ id: open, files: ['search.ts'] }] });
  expect((await bench.call(session, 'create_task', { ...task, dependsOn: [open] })).value.sameFiles).toHaveLength(1);
  expect((await bench.call(session, 'create_task', { ...task, brief: 'Write about v1.2 and e.g. this' })).value).not.toHaveProperty('sameFiles');
});
