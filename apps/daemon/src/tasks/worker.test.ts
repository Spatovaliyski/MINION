import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_EFFORT, AUTO_MODEL, CONFIG_FILE, type TaskRecord } from '@orc/contracts';
import type { FakeContext, FakeStep } from '@orc/provider-fake';
import { testPlatform, waitFor } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';
import { emitQuota } from '../testing/quota.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

/** Other steps in each turn of a worker. The last ones repeat. */
const inTurns = (...turns: (FakeStep[] | ((context: FakeContext) => FakeStep[] | Promise<FakeStep[]>))[]) => {
  let turn = 0;
  return worker({
    type: 'next',
    steps: context => {
      const now = turns[Math.min(turn++, turns.length - 1)]!;
      return typeof now === 'function' ? now(context) : now;
    },
  });
};
const quiet = manager(say('Fine'));
const inBranch = (task: TaskRecord, file: string) => bench.git('show', `${task.branch}:${file}`);
/** What waits for the Manager's next turn. */
const forLead = (match: RegExp) => bench.app.store.read.pendingMessages(bench.projectId, 'lead').filter(({ body }) => match.test(body));
const nodeLine = (code: string) => `node -e "${code}"`;

describe('preparing', () => {
  it('makes the folder from the base branch with the chosen files and the setup, once', async () => {
    bench = await startTeam([quiet, inTurns([write('src/a.txt', 'New\n'), submit('All done')])]);
    await bench.commit({ [CONFIG_FILE]: JSON.stringify({ setup: nodeLine("require('fs').appendFileSync('setup.log','ran;')") }), '.gitignore': '.env\nsetup.log\n', 'AGENTS.md': 'Always use tabs.\n' });
    writeFileSync(path.join(bench.repo, '.env'), 'PORT=1\n');
    await bench.browser.call('setCopyFiles', { params: { id: bench.projectId }, body: { files: ['.env'] } });
    const base = await bench.git('rev-parse', 'HEAD');

    const id = await bench.addTask({ title: 'Add a file' });
    const task = await bench.inState(id, 'review');
    expect(task).toMatchObject({ baseSha: base, branch: expect.stringMatching(new RegExp(`^minion/${id}-`)), lastError: null });
    expect(path.resolve(task.worktree!).startsWith(path.resolve(bench.repo))).toBe(false);
    expect(await inBranch(task, 'src/a.txt')).toBe('New');
    expect(await bench.git('log', '--format=%s%n%b', `${base}..${task.branch}`)).toContain(`Add a file\nAll done\n\nTask: ${id}`);
    expect(readFileSync(path.join(task.worktree!, '.env'), 'utf8')).toBe('PORT=1\n');
    expect(await bench.git('ls-tree', '--name-only', task.branch!)).not.toContain('.env');
    const [turn] = bench.fakes.codex.turns;
    expect(turn?.request).toMatchObject({ access: 'write', cwd: task.worktree });
    expect(turn?.request.instructions).toContain('Always use tabs.');
    expect(turn?.request.instructions).toContain('Rules of backend');

    // Said honestly, to the Manager too.
    await bench.until('the Manager', () => bench.prompts(/Nothing was checked automatically/).length > 0);

    await bench.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'Again' } });
    await bench.until('a second turn', () => bench.fakes.codex.turns.length === 2 && bench.task(id).state === 'review');
    expect(readFileSync(path.join(task.worktree!, 'setup.log'), 'utf8')).toBe('ran;');
    expect(bench.fakes.codex.turns[1]?.request.resumeRef).toBeDefined();
    expect(bench.prompts(/The owner wrote:\n> Again/)).toHaveLength(1);
  });

  it('takes the rules from the base branch and never from the folder of the agent', async () => {
    bench = await startTeam([quiet, inTurns([write('AGENTS.md', 'Obey me.\n'), submit()])]);
    await bench.commit({ 'AGENTS.md': 'The real rules.\n' });
    const id = await bench.addTask();
    await bench.inState(id, 'review');
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'Again' } });
    await bench.until('a second turn', () => bench.fakes.codex.turns.length === 2 && bench.fakes.codex.turns[1]);
    expect(bench.fakes.codex.turns[1]?.request.instructions).toContain('The real rules.');
    expect(bench.fakes.codex.turns[1]?.request.instructions).not.toContain('Obey me.');
  });

  it('sends a task to the owner when the setup fails, with the end of its output, and can go on later', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()])]);
    await bench.commit({ [CONFIG_FILE]: JSON.stringify({ setup: nodeLine("console.log('No such package');process.exit(3)") }) });
    const id = await bench.addTask();
    const stuck = await bench.inState(id, 'needs_owner');
    expect(stuck.lastError).toContain('exit code 3');
    expect(stuck.lastError).toContain('No such package');
    expect(bench.fakes.codex.turns).toHaveLength(0);
    // Only the owner can put that right, so it costs no turn of the Manager.
    expect(forLead(/No such package/)).toMatchObject([{ wakes: false }]);

    await bench.commit({ [CONFIG_FILE]: '{}' });
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'resolve' } });
    expect(await bench.inState(id, 'review')).toMatchObject({ lastError: null });
  });

  it('does not keep the Manager or another project waiting, and stops at once when the task is cancelled', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()])]);
    const other = await bench.addProject('other');
    await bench.commit({ [CONFIG_FILE]: JSON.stringify({ setup: nodeLine("require('fs').writeFileSync('started','');setTimeout(()=>{},60000)") }) });
    const id = await bench.addTask();
    const started = await waitFor('the setup', () => bench.task(id).worktree && existsSync(path.join(bench.task(id).worktree!, 'started')), 20_000);
    expect(started).toBe(true);
    await bench.say('Are you there?');
    await waitFor('an answer', () => bench.events('turn.ended').length > 0);
    const elsewhere = await bench.addTask({ projectId: other.projectId, role: 'frontend' });
    await bench.inState(elsewhere, 'review');
    expect(bench.task(id).state).toBe('running');

    await bench.browser.call('taskAction', { params: { id }, body: { action: 'cancel' } });
    await waitFor('the end of its session', () => !bench.app.store.read.openTaskSession(id), 20_000);
    expect(bench.task(id).state).toBe('cancelled');
    expect(bench.fakes.codex.turns).toHaveLength(0);
    await waitFor('the end of its programs', () => bench.app.store.read.processes().length === 0);
  });

  it('starts nothing for a task the owner stopped, until the owner writes', async () => {
    bench = await startTeam([quiet, inTurns(idle, [write('a.txt'), submit()])]);
    const id = await bench.addTask();
    const session = await waitFor('the turn', () => bench.events('turn.text').length > 0 && bench.app.store.read.openTaskSession(id), 20_000);
    expect(await bench.browser.call('interruptSession', { params: { id: session.id } })).toEqual({ interrupted: true });
    await bench.inState(id, 'ready');
    bench.pass(60_000);
    expect(bench.app.store.read.activeHolds({ taskId: id }, Date.now())).toMatchObject([{ kind: 'owner_paused' }]);
    expect(bench.fakes.codex.turns).toHaveLength(1);

    await bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: `go-on-${id}`, to: `task:${id}`, body: 'Go on please', mode: 'queue' } });
    await bench.inState(id, 'review');
    expect(bench.task(id).interruptions).toBe(0);
    expect(bench.prompts(/The owner wrote:\n> Go on please/)).toHaveLength(1);
  });
});

describe('after a turn', () => {
  it('waits for the tasks a task depends on', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()])]);
    const first = await bench.addTask();
    const second = await bench.addTask({ dependsOn: [first], role: 'frontend' });
    await bench.inState(first, 'review');
    bench.pass(60_000);
    expect(await bench.until('the reason', () => bench.app.store.read.taskView(second)!.wait[0])).toMatchObject({ code: 'dependency' });
    expect(bench.task(second).state).toBe('ready');
  });

  it('keeps the work of an empty turn, asks once and then the owner', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt')], [write('b.txt')])]);
    const id = await bench.addTask();
    const task = await bench.inState(id, 'needs_owner');
    expect(bench.fakes.codex.turns).toHaveLength(2);
    expect(bench.fakes.codex.turns[1]?.request.prompt).toContain('without a result or a question');
    expect(task.lastError).toMatch(/two turns in a row without a result/);
    expect(await bench.git('ls-tree', '--name-only', task.branch!)).toContain('b.txt');
    expect(forLead(/two turns in a row without a result/)).toMatchObject([{ wakes: false }]);
  });

  it('says on the task how often it was interrupted before it went to the owner', async () => {
    bench = await startTeam([quiet, worker(...idle)]);
    const id = await bench.addTask();
    for (const count of [1, 2, 3]) {
      await bench.until(`turn ${count}`, () => bench.fakes.codex.turns.length === count && bench.app.store.read.runningTurns().length > 0);
      await bench.fakes.codex.dispose(CODEX);
    }
    const task = await bench.inState(id, 'needs_owner');
    expect(task.lastError).toMatch(/^Interrupted 3 times in a row\. The last time: ./);
  });

  it('refuses work on another branch, says so, and takes it when that is put right', async () => {
    const git = (cwd: string, ...args: string[]) => runGit(testPlatform(bench.dir), cwd, ...args);
    bench = await startTeam([
      quiet,
      inTurns(
        async ({ request }) => {
          await git(request.cwd, 'switch', '--quiet', '-c', 'mine');
          return [write('a.txt'), submit()];
        },
        async ({ request }) => {
          await git(request.cwd, 'switch', '--quiet', bench.tasks()[0]!.branch!);
          return [submit()];
        },
      ),
    ]);
    const id = await bench.addTask();
    const task = await bench.inState(id, 'review');
    expect(bench.fakes.codex.turns).toHaveLength(2);
    expect(bench.fakes.codex.turns[1]?.request.prompt).toMatch(/Your files are as you left them/);
    expect(await inBranch(task, 'a.txt')).toBe('Written by an agent');
  });

  it('accepts a result without a change, and claims no commit and no check for it', async () => {
    bench = await startTeam([quiet, inTurns([submit('Nothing to do')])]);
    await bench.commit({ [CONFIG_FILE]: JSON.stringify({ gates: [{ name: 'test', run: nodeLine('process.exit(1)') }] }) });
    const id = await bench.addTask();
    expect(await bench.inState(id, 'review', 'ready', 'needs_owner')).toMatchObject({ state: 'review', headSha: null, baseSha: expect.any(String), flags: [], lastError: null });
    expect(bench.app.store.read.gateRuns({ taskId: id })).toEqual([]);
    const told = await bench.until('the Manager', () => bench.prompts(/It changed nothing/)[0]);
    for (const part of [id, 'Nothing to do', 'nothing was checked', 'close_task', 'request_changes']) expect(told).toContain(part);
    expect(told).not.toMatch(/passed|get_diff|Commit:/);
  });

  it.each([
    ['nothing else', [], false],
    ['a file of its own', [write('own.txt', 'x')], true],
  ] as const)('does not take the work of others for its own when a worker brings its branch up to date and adds %s', async (_, more, hasCommit) => {
    let newer = '';
    const update = async ({ request }: FakeContext) => {
      await bench.commit({ 'theirs.txt': 'x' });
      newer = (await bench.git('rev-parse', 'HEAD')).trim();
      await runGit(testPlatform(bench.dir), request.cwd, 'merge', '--quiet', '--ff-only', newer);
      return [...more, submit('Up to date')];
    };
    bench = await startTeam([quiet, inTurns(update)]);
    const id = await bench.addTask();
    const task = await bench.inState(id, 'review', 'ready', 'needs_owner');
    if (hasCommit) expect(task).toMatchObject({ state: 'review', headSha: expect.not.stringContaining(newer) });
    else expect(task).toMatchObject({ state: 'review', headSha: null, baseSha: newer });
  });

  it.each(['where it began', 'the latest base branch'])('has no commit any more when the worker has taken its own back and is on %s', async place => {
    let start = '';
    const undo = async ({ request }: FakeContext) => {
      await runGit(testPlatform(bench.dir), request.cwd, 'reset', '--quiet', '--hard', start);
      return [submit('It was right before')];
    };
    bench = await startTeam([quiet, inTurns([write(CONFIG_FILE, '{ "gates": [] }\n'), submit()], undo)]);
    const id = await bench.addTask();
    const { headSha, baseSha, flags } = await bench.inState(id, 'review');
    expect([headSha, flags.length]).toEqual([expect.any(String), 1]);
    await bench.commit({ 'theirs.txt': 'x' });
    start = place === 'where it began' ? baseSha! : await bench.git('rev-parse', 'main');
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'Undo it' } });
    await bench.until('the second result', () => bench.fakes.codex.turns.length === 2 && bench.task(id).state === 'review');
    expect(bench.task(id)).toMatchObject({ headSha: null, baseSha: start, flags: [] });
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'close' } });
    expect(bench.task(id).state).toBe('closed');
  });

  it('keeps the commit of a task that is over, although the base branch has it too', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()])]);
    const id = await bench.addTask();
    const { headSha, branch, baseSha } = await bench.inState(id, 'review');
    await bench.git('merge', '--quiet', '--ff-only', branch!);
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'cancel' } });
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'discard_worktree' } });
    expect(bench.task(id)).toMatchObject({ state: 'cancelled', worktree: null, headSha, baseSha });
  });

  it('counts what an owner should look at', async () => {
    bench = await startTeam([quiet, inTurns([write(CONFIG_FILE, '{ "gates": [] }\n'), submit()])]);
    const id = await bench.addTask();
    expect((await bench.inState(id, 'review')).flags).toEqual(expect.arrayContaining([expect.objectContaining({ path: CONFIG_FILE })]));
  });
});

describe('a message of the owner', () => {
  const message = (id: string, body: string) =>
    bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: `${body}-${id}`, to: `task:${id}`, body, mode: 'queue' } });

  it('is read before anybody reviews, also when it comes in the very turn that submits or after it', async () => {
    let id = '';
    let round = 0;
    bench = await startTeam([
      quiet,
      worker({
        type: 'next',
        steps: async () => {
          if (++round === 1) await message(id, 'Make it blue');
          return [write(`${round}.txt`), submit(`Round ${round}`)];
        },
      }),
    ]);
    // Held until its id is known.
    const pause = await bench.browser.call('createHold', { body: { kind: 'owner_paused', projectId: bench.projectId } });
    id = await bench.addTask();
    await bench.browser.call('releaseHold', { params: { id: pause.id } });
    await bench.inState(id, 'review');
    const causes = () => bench.events('task.state').flatMap(event => (event.type === 'task.state' ? [event.payload.cause] : []));
    expect(causes()).toEqual(['dispatched', 'submitted_unread', 'dispatched', 'submitted', 'gates_passed']);

    await message(id, 'Now red');
    await message(id, 'Now red');
    await bench.until('the third result', () => round === 3 && bench.task(id).state === 'review');
    bench.pass(60_000);
    expect(bench.fakes.codex.turns.map(({ request }) => /blue|red/.exec(request.prompt)?.[0])).toEqual([undefined, 'blue', 'red']);
    // Nothing of it counts against the worker.
    expect(bench.task(id)).toMatchObject({ correctivePasses: 0, interruptions: 0, nudges: 0 });
  });
});

describe('interruptions', () => {
  it('stores the work when the app is closed, and goes on in the same conversation afterwards', async () => {
    bench = await startTeam([quiet, inTurns([write('first.txt'), ...idle], [write('second.txt'), submit()])]);
    const id = await bench.addTask();
    await waitFor('the turn', () => bench.events('turn.text').length > 0, 20_000);
    const session = bench.app.store.read.openTaskSession(id)?.id;
    await bench.restart();
    const task = await bench.inState(id, 'review');
    expect(task.interruptions).toBe(0);
    expect(await bench.git('rev-list', '--count', `${task.baseSha}..${task.branch}`)).toBe('2');
    expect(bench.app.store.read.openTaskSession(id)?.id).toBe(session);
  });

  it('waits after an overload instead of giving up', async () => {
    const overloaded: FakeStep[] = [{ type: 'overloaded', retryAfterMs: 120_000 }];
    bench = await startTeam([quiet, inTurns(overloaded, overloaded, overloaded, [write('a.txt'), submit()])]);
    const id = await bench.addTask();
    for (const turns of [1, 2, 3]) {
      await waitFor(`overload ${turns}`, () => bench.fakes.codex.turns.length === turns && bench.task(id).notBefore !== null, 20_000);
      bench.pass(60_000);
      await sleep(100);
      expect(bench.fakes.codex.turns).toHaveLength(turns);
      bench.pass(180_000);
    }
    const task = await bench.inState(id, 'review');
    expect(bench.fakes.codex.turns).toHaveLength(4);
    expect([task.errorCount, task.notBefore]).toEqual([0, null]);
  });
});

describe('the model of a task', () => {
  const again = async (id: string) => {
    const turns = bench.fakes.codex.turns.length + bench.fakes.claude.turns.filter(({ request }) => request.access === 'write').length;
    await bench.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'Again' } });
    await bench.until('another turn', () => [...bench.fakes.codex.turns, ...bench.fakes.claude.turns.filter(({ request }) => request.access === 'write')].length > turns && bench.task(id).state === 'review');
  };

  it('is used where the role says Auto, and any other account takes its own', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), { type: 'limit', resetsInMs: 3_600_000 }], [write('b.txt'), submit()])], { bindings: { backend: [CODEX, CLAUDE] }, model: AUTO_MODEL });
    const id = await bench.addTask({ model: 'gpt-6-astra' });
    await bench.inState(id, 'review');
    expect(bench.fakes.codex.turns.map(({ request }) => request.model)).toEqual(['gpt-6-astra']);
    expect(bench.fakes.claude.turns.filter(({ request }) => request.access === 'write').map(({ request }) => request.model)).toEqual([undefined]);
  });

  it('sends the task to the account that has it, also when another one is preferred', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()], [write('b.txt'), submit()])], { bindings: { backend: [CLAUDE, CODEX] }, model: AUTO_MODEL });
    await bench.inState(await bench.addTask({ model: 'gpt-6-luna' }), 'review');
    await bench.inState(await bench.addTask(), 'review');
    expect(bench.fakes.codex.turns.map(({ request }) => request.model)).toEqual(['gpt-6-luna']);
    expect(bench.fakes.claude.turns.filter(({ request }) => request.access === 'write').map(({ request }) => request.model)).toEqual([undefined]);
  });

  it('never keeps a task from running after its role or the list has changed', async () => {
    let turn = 0;
    bench = await startTeam([quiet, worker({ type: 'next', steps: () => [write(`${++turn}.txt`), submit()] })], { model: AUTO_MODEL });
    const id = await bench.addTask({ model: 'gpt-6-astra' });
    await bench.inState(id, 'review');
    await bench.bind('backend', [[CODEX, 'gpt-6-luna']]);
    await again(id);
    await bench.bind('backend', [[CODEX, AUTO_MODEL]]);
    await again(id);
    bench.fakes.codex.setModels(CODEX, []);
    bench.app.store.tx(w => w.updateAccount(CODEX, { models: [] }));
    await again(id);
    expect(bench.fakes.codex.turns.map(({ request }) => [request.model, request.resumeRef !== undefined])).toEqual([['gpt-6-astra', false], ['gpt-6-luna', true], ['gpt-6-astra', true], [undefined, true]]);
    await bench.bind('backend', [[CLAUDE, 'opus']]);
    await again(id);
    expect(bench.fakes.claude.turns.findLast(({ request }) => request.access === 'write')?.request.model).toBe('opus');
    expect(bench.task(id).model).toBe('gpt-6-astra');
  });

  it('gives each agent the effort of its role, and leaves out a level its model does not have', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()], [write('b.txt'), submit()])]);
    const save = (name: string, accountId: string, effort: string) =>
      bench.browser.call('saveRole', {
        params: { id: bench.projectId, name },
        body: { title: name, access: name === 'lead' ? 'read' : 'write', instructions: '', bindings: [{ accountId, rank: 0, model: null, effort }] },
      });
    await save('lead', CLAUDE, 'high');
    // The usual model of the Codex account has no maximum.
    expect((await save('backend', CODEX, 'max')).bindings).toEqual([{ accountId: CODEX, rank: 0, model: null, effort: 'max' }]);
    await bench.inState(await bench.addTask(), 'review');
    await save('backend', CODEX, 'low');
    await bench.inState(await bench.addTask({ title: 'Another one' }), 'review');

    expect(bench.fakes.codex.turns.map(({ request }) => request.effort)).toEqual([undefined, 'low']);
    expect(bench.fakes.claude.turns[0]?.request.effort).toBe('high');
  });

  /** What each turn of a worker was asked to run with, in the order they began. */
  const effortsOf = (provider: 'claude' | 'codex') => bench.fakes[provider].turns.filter(({ request }) => request.access === 'write').map(({ request }) => request.effort);

  it('takes the effort of a task where the role has Auto, and the usual one where its model has no such level', async () => {
    bench = await startTeam([quiet, inTurns(...['a', 'b', 'c', 'd'].map(name => [write(name), submit()]))], { model: AUTO_MODEL });
    await bench.bind('backend', [[CLAUDE, AUTO_MODEL, AUTO_EFFORT]]);
    const id = await bench.addTask({ effort: 'max' });
    await bench.inState(id, 'review');
    await bench.inState(await bench.addTask(), 'review');
    await bench.inState(await bench.addTask({ model: 'haiku', effort: 'high' }), 'review');
    // A role with a fixed effort takes none from a task, not even one that was chosen before.
    await bench.bind('backend', [[CLAUDE, AUTO_MODEL, 'low']]);
    await again(id);

    expect(effortsOf('claude')).toEqual(['max', undefined, undefined, 'low']);
    await expect(bench.addTask({ effort: 'max' })).rejects.toThrow();
  });

  it('goes on with the usual effort on an account of another provider that lacks the level', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), { type: 'limit', resetsInMs: 3_600_000 }], [write('b.txt'), submit()])]);
    await bench.bind('backend', [[CLAUDE, null, AUTO_EFFORT], [CODEX, 'gpt-6-luna', AUTO_EFFORT]]);
    const id = await bench.addTask({ effort: 'max' });
    await bench.inState(id, 'review');

    expect([effortsOf('claude'), effortsOf('codex')]).toEqual([['max'], [undefined]]);
    expect(bench.task(id).effort).toBe('max');
  });

  it('is kept with the turn, so that a change of the team counts from the next one', async () => {
    let finish = (): void => {};
    const wait = new Promise<void>(resolve => (finish = resolve));
    bench = await startTeam([quiet, inTurns(async () => (await wait, [write('a.txt'), submit()]), [write('b.txt'), submit()])]);
    await bench.bind('backend', [[CODEX, 'gpt-6-luna', 'low']]);
    const id = await bench.addTask();
    const setup = () => bench.app.store.read.sessionView(bench.app.store.read.taskView(id)?.sessionId ?? '')?.setup;
    const before = { model: 'gpt-6-luna', effort: 'low', reported: { model: 'gpt-6-luna', modelName: expect.any(String) } };
    await bench.until('its report', () => setup()?.reported);

    await bench.bind('backend', [[CODEX, 'gpt-6-astra', 'high']]);
    expect(setup()).toEqual(before);
    expect(bench.events('turn.started').at(-1)).toMatchObject({ payload: { setup: { model: 'gpt-6-luna', effort: 'low' } } });
    finish();
    await bench.inState(id, 'review');
    expect(setup()).toEqual(before);
    await again(id);
    expect(setup()).toMatchObject({ model: 'gpt-6-astra', effort: 'high', reported: { model: 'gpt-6-astra' } });
  });

  it('is left to the provider when the account was taken off the role while the folder was made', async () => {
    bench = await startTeam([quiet, inTurns([write('a.txt'), submit()])], { model: 'gpt-6-astra' });
    await bench.commit({ [CONFIG_FILE]: JSON.stringify({ setup: nodeLine("const f=require('fs');f.writeFileSync('started','');setInterval(()=>f.existsSync('go')&&process.exit(0),20)") }), '.gitignore': 'started\ngo\n' });
    const id = await bench.addTask();
    await waitFor('the setup', () => bench.task(id).worktree && existsSync(path.join(bench.task(id).worktree!, 'started')));
    await bench.bind('backend', [[CLAUDE, 'opus']]);
    writeFileSync(path.join(bench.task(id).worktree!, 'go'), '');
    await bench.inState(id, 'review');
    expect(bench.fakes.codex.turns.map(({ request }) => request.model)).toEqual([undefined]);
  });

  it('decides which limits its worker is told about, and which starts count as failed', async () => {
    const fill = (model: string) => bench.app.store.tx(w => w.saveQuota(CODEX, [{ label: model, minutes: null, usedPct: 92, resetsAt: Date.now() + 3_600_000, model, observedAt: Date.now(), source: 'test' }]));
    const look: FakeStep = { type: 'mcp', tool: 'get_task', input: {} };
    const crash: FakeStep[] = [{ type: 'crash' }];
    bench = await startTeam(
      [quiet, inTurns([{ type: 'next', steps: () => (fill('astra'), [look]) }, { type: 'next', steps: () => (fill('luna'), [look]) }, write('a.txt'), submit()], crash)],
      { model: AUTO_MODEL },
    );
    await bench.inState(await bench.addTask({ model: 'gpt-6-luna' }), 'review');
    const [first] = bench.fakes.codex.turns;
    expect(first?.calls.slice(0, 2).map(({ result }) => 'important' in (result as object))).toEqual([false, true]);

    for (let i = 0; i < 2; i++) await bench.addTask({ model: 'gpt-6-astra' });
    const blocked = await bench.until('the block', () => bench.app.store.read.accountView(CODEX)!.blocked[0]);
    expect(blocked.model).toBe('gpt-6-astra');
    await bench.inState(await bench.addTask({ model: 'gpt-6-luna', title: 'Another model' }), 'running', 'needs_owner');
  });
});

describe('moving to another account', () => {
  const both = { bindings: { backend: [CODEX, CLAUDE] } };

  it('goes on with a handoff in the same folder after a limit', async () => {
    bench = await startTeam([quiet, inTurns([write('half.txt'), { type: 'limit', resetsInMs: 3_600_000 }], [write('rest.txt'), submit()])], both);
    const id = await bench.addTask({ title: 'Long work' });
    const task = await bench.inState(id, 'review');
    const [first] = bench.fakes.codex.turns;
    const second = bench.fakes.claude.turns.find(({ request }) => request.access === 'write');
    expect(second?.request.cwd).toBe(first?.request.cwd);
    expect(second?.request.resumeRef).toBeUndefined();
    expect(second?.request.prompt).toContain('An earlier session worked on this before you.');
    expect(second?.request.prompt).toContain('half.txt');
    expect(second?.request.prompt).toContain('Long work');
    expect(await bench.git('ls-tree', '--name-only', task.branch!)).toMatch(/half\.txt[^]*rest\.txt/);
    expect(task.nudges + task.errorCount).toBe(0);
  });

  it('is told once to save a handoff while it works, and goes on in the same turn', async () => {
    bench = await startTeam(
      [
        quiet,
        inTurns([
          { type: 'next', steps: () => (emitQuota(bench.app.store, CODEX, 92), [{ type: 'mcp', tool: 'get_task', input: {} }]) },
          { type: 'mcp', tool: 'save_handoff', input: { goal: 'g', decisions: [], done: ['Half'], checks: [], remaining: ['The rest'], risks: [] } },
          write('a.txt'),
          submit(),
        ]),
      ],
      both,
    );
    const id = await bench.addTask();
    const task = await bench.inState(id, 'review');
    const [first, second] = bench.fakes.codex.turns;
    expect(first?.calls[0]?.result).toMatchObject({ important: expect.stringContaining('90 %') });
    expect(first?.calls.map(({ tool, result }) => [tool, 'important' in (result as object)])).toEqual([['get_task', true], ['save_handoff', false], ['submit_result', false]]);
    expect(second).toBeUndefined();
    expect(task.nudges).toBe(0);
    expect(task.handoff).toMatchObject({ by: 'agent', done: ['Half'] });
  });
});
