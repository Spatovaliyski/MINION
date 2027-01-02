import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_EFFORT, AUTO_MODEL, DECIDES_MS, type ModelInfo } from '@orc/contracts';
import { demoScripts, sampleModels } from '@orc/provider-fake';
import { runGit } from '../testing/git.ts';
import { newKey, testPlatform, waitFor } from '../testing/bench.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const snapshot = async (repo: string) => {
  const git = (...args: string[]) => runGit(testPlatform(bench.dir), repo, ...args);
  return { head: await git('rev-parse', 'HEAD'), branch: await git('symbolic-ref', 'HEAD'), status: await git('status', '--porcelain'), config: readFileSync(path.join(repo, '.git', 'config'), 'utf8') };
};

it('turns a goal in each of two projects into finished work, on two providers at the same time', async () => {
  bench = await startTeam(demoScripts(), { model: AUTO_MODEL });
  const second = await bench.addProject('second');
  const repos = [
    { projectId: bench.projectId, repo: bench.repo, goal: 'Add a page with our opening hours' },
    { projectId: second.projectId, repo: second.repo, goal: 'Add a page with our prices' },
  ];
  const before = await Promise.all(repos.map(({ repo }) => snapshot(repo)));

  for (const { projectId, goal } of repos) {
    await bench.browser.call('sendMessage', { params: { id: projectId }, body: { idempotencyKey: newKey(), to: 'lead', body: goal, mode: 'queue' } });
  }
  const { read } = bench.app.store;
  await bench.until('all work approved by the Managers', () => repos.every(({ projectId }) => read.pendingApprovals({ projectId }).length === 2), 120_000);

  for (const { projectId, repo, goal } of repos) {
    const [findings, ...tasks] = bench.tasks(projectId).sort((a, b) => Number(a.kind === 'change') - Number(b.kind === 'change'));
    // Read in the project's own folder and accepted by the Manager alone.
    expect(findings).toMatchObject({ title: `Findings: ${goal}`, kind: 'report', state: 'accepted', headSha: null, worktree: null });
    expect(tasks.map(({ title, role, state }) => [title, role, state]).sort()).toEqual([
      [`Content: ${goal}`, expect.any(String), 'review'],
      [`Page: ${goal}`, expect.any(String), 'review'],
    ]);
    expect(new Set(tasks.map(({ role }) => role))).toEqual(new Set(['backend', 'frontend']));
    // The Manager chose a small model for the texts and a strong one for the page, and the agents ran with them.
    for (const task of tasks) {
      expect(task.model).toMatch(task.title.startsWith('Content') ? /haiku|luna/ : /opus|astra/);
      const used = [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].filter(({ request }) => request.cwd === task.worktree).map(({ request }) => request.model);
      expect(new Set(used)).toEqual(new Set([task.model]));
    }
    // All of it is one goal, named by the owner's message: the Manager's turns, its reviews and its workers.
    const usage = await bench.browser.call('projectUsage', { params: { id: projectId } });
    expect(usage.groups.map(({ group }) => group)).toEqual(['lead', 'review', 'worker']);
    expect(usage.goals.map(({ messageId, groups }) => [read.message(messageId)?.body, groups])).toEqual([[goal, usage.groups]]);
    for (const { unreported } of usage.groups) expect(unreported).toBe(0);
    // The page was sent back once.
    expect(tasks.map(({ correctivePasses }) => correctivePasses).sort()).toEqual([0, 1]);
    for (const task of tasks) {
      const changed = await runGit(testPlatform(bench.dir), repo, 'diff', '--name-only', task.baseSha!, task.headSha!);
      expect(changed).toMatch(task.title.startsWith('Content') ? /^src\/[\w-]+\/content\.mjs$/ : /^src\/[\w-]+\/page\.mjs$/);
      expect(existsSync(path.join(repo, changed))).toBe(false);
    }
  }
  expect(await Promise.all(repos.map(({ repo }) => snapshot(repo)))).toEqual(before);
  const turns = [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].map(({ request }) => request);
  const roots = repos.map(({ repo }) => path.resolve(repo));
  for (const { cwd, access } of turns) expect(access).toBe(roots.includes(path.resolve(cwd)) ? 'read' : 'write');
});

it('has the Managers and workers of several projects at work side by side', async () => {
  bench = await startTeam([manager(...idle), worker(...idle)]);
  const second = await bench.addProject('second');
  await bench.addTask({ role: 'backend' });
  await bench.addTask({ role: 'frontend', projectId: second.projectId });
  for (const id of [bench.projectId, second.projectId]) {
    await bench.browser.call('sendMessage', { params: { id }, body: { idempotencyKey: newKey(), to: 'lead', body: 'Go', mode: 'queue' } });
  }
  const { read } = bench.app.store;
  const running = await waitFor('four turns at once', () => read.runningTurns().length === 4 && read.runningTurns().map(turn => read.session(turn.sessionId)!));
  expect(running.map(({ role, accountId }) => [role, accountId]).sort()).toEqual([['backend', 'acc-codex'], ['frontend', 'acc-claude'], ['lead', 'acc-claude'], ['lead', 'acc-claude']]);
});

describe('tools', () => {
  const ready = async (id: string) => {
    await waitFor('the agent', () => bench.app.store.read.runningTurn(id) && bench.events('turn.text').some(event => event.sessionId === id));
    return id;
  };
  /** A Manager in the middle of a turn. */
  const lead = async () => {
    await bench.say('Go');
    await waitFor('the lead', () => bench.app.store.read.openLeadSession(bench.projectId));
    return ready(bench.sessionId());
  };
  const workerOf = async (taskId: string) => ready((await waitFor('the worker', () => bench.app.store.read.openTaskSession(taskId))).id);

  it('does a repeated call once, also while the first one still runs', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)]);
    const session = await lead();
    const input = { title: 'One', brief: 'b', acceptance: 'a', role: 'backend' };
    const [a, b] = await Promise.all([bench.call(session, 'create_task', input, 77), bench.call(session, 'create_task', input, 77)]);
    const c = await bench.call(session, 'create_task', input, 77);
    expect(a).toMatchObject({ ok: true, value: { id: expect.any(String) } });
    expect([b, c]).toEqual([a, a]);
    expect(bench.tasks()).toHaveLength(1);
    await bench.call(session, 'create_task', input, 78);
    expect(bench.tasks()).toHaveLength(2);
  });

  it('shows a Manager its own project only, and a worker its own task only', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)]);
    const other = await bench.addProject('other');
    const foreign = await bench.addTask({ projectId: other.projectId, title: 'Secret plan' });
    const mine = await bench.addTask({ title: 'Mine' });
    const sibling = await bench.addTask({ title: 'Sibling', role: 'frontend' });
    const session = await lead();

    const board = await bench.call(session, 'get_board', {});
    expect(board.value.tasks.map((task: { title: string }) => task.title).sort()).toEqual(['Mine', 'Sibling']);
    expect(board.value.roles).toEqual(expect.arrayContaining([{ name: 'backend', title: 'Backend', accounts: ['Codex'] }]));
    expect(JSON.stringify(board.value)).not.toContain('Secret plan');
    for (const [tool, input] of [['get_task', {}], ['get_diff', {}], ['update_task', { cancel: true }], ['request_changes', { feedback: 'x' }], ['approve_task', { headSha: 'a'.repeat(40) }]] as const) {
      expect(await bench.call(session, tool, { taskId: foreign, ...input })).toMatchObject({ ok: false });
    }
    expect(bench.task(foreign).state).not.toBe('cancelled');
    expect(await bench.call(session, 'create_task', { title: 't', brief: 'b', acceptance: 'a', role: 'backend', dependsOn: [foreign] })).toMatchObject({ ok: false });

    const at = await workerOf(mine);
    expect(await bench.call(at, 'get_task', {})).toMatchObject({ ok: true, value: { id: mine, brief: 'Do something' } });
    expect(await bench.call(at, 'get_task', { taskId: sibling })).toMatchObject({ ok: false });
    expect(await bench.call(at, 'create_task', { title: 't', brief: 'b', acceptance: 'a', role: 'backend' })).toMatchObject({ ok: false });
    expect(await bench.call(at, 'report_progress', { text: 'Half way' })).toMatchObject({ ok: false });

    // New criteria reach a worker that has begun with the old ones, and only what is new.
    expect(await bench.call(session, 'update_task', { taskId: mine, acceptance: 'It is fast', brief: 'Do something' })).toMatchObject({ ok: true });
    expect(bench.task(mine).acceptance).toBe('It is fast');
    const [change] = bench.app.store.read.pendingMessages(bench.projectId, `task:${mine}`);
    expect(change).toMatchObject({ sender: 'lead', body: expect.stringMatching(/this counts\.\n\nAcceptance criteria:\nIt is fast$/) });
  });

  it('tells the Manager how many workers may run at once and how many do, as the scheduler counts them', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)]);
    const setSlots = (workerSlots: number | null) => bench.browser.call('updateSettings', { body: { workerSlots } });
    const limit = (id: string, maxParallel: number) => bench.browser.call('updateAccount', { params: { id }, body: { maxParallel } });
    await setSlots(4);
    await limit(CODEX, 1);
    await limit(CLAUDE, 3);
    const other = await bench.addProject('other');
    const foreign = await bench.addTask({ projectId: other.projectId, title: 'Secret plan', role: 'frontend' });
    const mine = await bench.addTask({ title: 'Mine' });
    await workerOf(foreign);
    await workerOf(mine);
    const session = await lead();
    const board = async () => (await bench.call(session, 'get_board', {})).value;

    const set = await board();
    // One of the two works for the other project, of which nothing else is told.
    expect(set.workerSlotsInUse).toBe('2 of 4');
    expect(set.running).toEqual([{ taskId: mine, account: 'Codex' }]);
    expect(set.accounts.map(({ name, workerSlotsInUse }: { name: string; workerSlotsInUse: string }) => [name, workerSlotsInUse]).sort()).toEqual([['Claude', '1 of 3'], ['Codex', '1 of 1']]);
    expect(JSON.stringify(set)).not.toMatch(new RegExp(`Secret plan|${foreign}|${other.projectId}`));
    expect(bench.prompts(/"workerSlotsInUse":"2 of 4"/)).toHaveLength(1);

    await setSlots(null);
    const { slots } = await bench.browser.call('system');
    expect((await board()).workerSlotsInUse).toBe(`2 of ${slots.worker.total}, automatic`);
  });

  it('offers the Manager models only where the role leaves them open, and takes no other', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)]);
    const task = { title: 't', brief: 'b', acceptance: 'a', role: 'backend' };
    const old = { id: 'claude-opus-5', name: 'Opus 5', description: '', isDefault: false, isOlder: true };
    const long = { id: 'wordy', name: 'Wordy', description: 'Very '.repeat(60), isDefault: false };
    // Also what the provider says, for when the account is checked meanwhile.
    const list = (models: ModelInfo[]) => {
      bench.fakes.claude.setModels(CLAUDE, models);
      bench.app.store.tx(w => w.updateAccount(CLAUDE, { models }));
    };
    list([...sampleModels.claude.slice(0, 1), long, old]);
    const session = await lead();
    const roleOnBoard = async () => (await bench.call(session, 'get_board', {})).value.roles.find((role: { name: string }) => role.name === 'backend');
    const create = (model?: string) => bench.call(session, 'create_task', { ...task, ...(model !== undefined && { model }) });

    expect(await roleOnBoard()).toEqual({ name: 'backend', title: 'Backend', accounts: ['Codex'] });
    expect(await create('gpt-6-luna')).toMatchObject({ ok: false, value: expect.stringMatching(/fixed models.*Leave out "model"/) });

    // Only the account that is on Auto counts, even when the other one has such a model.
    await bench.bind('backend', [[CODEX, 'gpt-6-luna'], [CLAUDE, AUTO_MODEL]]);
    expect((await roleOnBoard()).models).toEqual([
      { id: 'opus', account: 'Claude', about: 'Opus 5.6 · For complex work and everyday tasks', usual: true },
      { id: 'wordy', account: 'Claude', about: expect.stringMatching(/^Very .{0,115}…$/) },
    ]);
    for (const wrong of ['gpt-6-luna', 'auto', 'Opus']) {
      expect(await create(wrong)).toMatchObject({ ok: false, value: expect.stringContaining('leave out "model": opus, wordy') });
    }
    expect(bench.tasks()).toEqual([]);
    const made = await create('opus');
    const plain = await create();
    const { value: { tasks } } = await bench.call(session, 'get_board', {});
    expect(tasks.map(({ id, model }: { id: string; model?: string }) => [id, model])).toEqual([[made.value.id, 'opus'], [plain.value.id, undefined]]);

    // The owner's route has the same rule.
    const body = { title: 't', brief: 'b', acceptance: 'a', role: 'backend' };
    expect((await bench.browser.ask('createTask', { params: { id: bench.projectId }, body: { ...body, model: 'gpt-6-luna' } })).status).toBe(400);
    expect(await bench.browser.call('createTask', { params: { id: bench.projectId }, body: { ...body, model: 'wordy' } })).toMatchObject({ model: 'wordy' });
    // The Manager isn't told of older models, but the owner can choose one.
    expect(await bench.browser.call('createTask', { params: { id: bench.projectId }, body: { ...body, model: old.id } })).toMatchObject({ model: old.id });

    // Nothing starts on a paused account, so its models are no choice either.
    bench.app.store.tx(w => w.updateAccount(CLAUDE, { enabled: false }));
    expect(await roleOnBoard()).not.toHaveProperty('models');
    expect(await create('opus')).toMatchObject({ ok: false });
    bench.app.store.tx(w => w.updateAccount(CLAUDE, { enabled: true }));

    list([]);
    expect(await roleOnBoard()).not.toHaveProperty('models');
    expect(await create('opus')).toMatchObject({ ok: false, value: expect.stringContaining('has models to choose from') });
  });

  it('offers the Manager levels of effort only where the role leaves them open, and takes no other', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)]);
    const task = { title: 't', brief: 'b', acceptance: 'a', role: 'backend' };
    const session = await lead();
    const board = async () => {
      const { value } = await bench.call(session, 'get_board', {});
      return [value.roles.find((role: { name: string }) => role.name === 'backend').efforts, typeof value.aboutEfforts];
    };
    const create = (effort?: string) => bench.call(session, 'create_task', { ...task, ...(effort !== undefined && { effort }) });
    expect(await board()).toEqual([undefined, 'undefined']);
    expect(await create('high')).toMatchObject({ ok: false, value: expect.stringMatching(/fixed effort.*Leave out "effort"/) });

    await bench.bind('backend', [[CLAUDE, 'opus', AUTO_EFFORT]]);
    expect(await board()).toEqual([['low, medium, high, xhigh, max'], 'string']);
    // By model where they differ, and none for a model that has none.
    await bench.bind('backend', [[CLAUDE, 'opus', AUTO_EFFORT], [CODEX, 'gpt-6-luna', AUTO_EFFORT]]);
    expect(await board()).toEqual([['opus: low, medium, high, xhigh, max', 'gpt-6-luna: low, medium, high, xhigh'], 'string']);
    for (const wrong of ['minimal', 'auto', '']) {
      expect(await create(wrong)).toMatchObject({ ok: false, value: expect.stringContaining('leave out "effort": low, medium, high, xhigh, max') });
    }
    expect(bench.tasks()).toEqual([]);

    const { value: { id } } = await create('max');
    expect(bench.task(id).effort).toBe('max');
    await bench.until('its turn', () => bench.fakes.claude.turns.some(({ request }) => request.effort === 'max'));
    expect((await bench.call(session, 'get_task', { taskId: id })).value).toMatchObject({ effort: 'max' });
    expect((await bench.call(session, 'update_task', { taskId: id, effort: null })).value).not.toHaveProperty('note');
    expect(bench.task(id).effort).toBeNull();
    expect((await bench.call(session, 'get_task', { taskId: id })).value).not.toHaveProperty('effort');
    await bench.call(session, 'update_task', { taskId: id, effort: 'low' });

    await bench.bind('backend', [[CLAUDE, 'opus', 'high']]);
    expect((await bench.call(session, 'get_task', { taskId: id })).value).toMatchObject({ effort: 'high', chosenEffortNotUsed: 'low' });
  });

  it('tells the Manager which model a task really gets', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)], { bindings: { backend: [CLAUDE, CODEX] }, model: AUTO_MODEL });
    const id = await bench.addTask({ model: 'opus' });
    const session = await lead();
    await bench.until('its turn', () => bench.fakes.claude.turns.some(({ request }) => request.access === 'write'));
    const shown = async () => {
      const { model, chosenModelNotUsed } = (await bench.call(session, 'get_task', { taskId: id })).value;
      return [model, chosenModelNotUsed];
    };
    expect(await shown()).toEqual(['opus', undefined]);

    // Its conversation stays on Claude, so a model of Codex changes nothing for now.
    const { value } = await bench.call(session, 'update_task', { taskId: id, model: 'gpt-6-luna' });
    expect(value.note).toContain('"Claude", which doesn\'t use "gpt-6-luna"');
    expect(await shown()).toEqual([undefined, 'gpt-6-luna']);
    expect((await bench.call(session, 'update_task', { taskId: id, model: 'haiku' })).value).not.toHaveProperty('note');

    await bench.bind('backend', [[CLAUDE, 'opus'], [CODEX, AUTO_MODEL]]);
    expect(await shown()).toEqual(['opus', 'haiku']);
  });

  it('changes the model of a task and takes it back, but not when the task is over', async () => {
    bench = await startTeam([manager(...idle), worker(...idle)], { model: AUTO_MODEL });
    const id = await bench.addTask();
    const session = await lead();
    const update = (model: string | null) => bench.call(session, 'update_task', { taskId: id, model });
    expect(await update('gpt-6-astra')).toMatchObject({ ok: true });
    expect(bench.task(id).model).toBe('gpt-6-astra');
    expect(await update('opus')).toMatchObject({ ok: false, value: expect.stringContaining('gpt-6-luna') });
    expect(bench.task(id).model).toBe('gpt-6-astra');
    // A change of something else leaves it alone.
    await bench.call(session, 'update_task', { taskId: id, priority: 3 });
    expect(bench.task(id)).toMatchObject({ model: 'gpt-6-astra', priority: 3 });
    expect(await update(null)).toMatchObject({ ok: true });
    expect(bench.task(id).model).toBeNull();
    await bench.call(session, 'update_task', { taskId: id, cancel: true });
    expect(await update('gpt-6-astra')).toMatchObject({ ok: false, value: expect.stringContaining('cancelled') });
  });

  it('takes a question to the Manager and the answer back, and holds the task meanwhile', async () => {
    let asked = false;
    bench = await startTeam([
      manager(...idle),
      worker({ type: 'next', steps: () => (asked ? [write('done.txt'), submit()] : ((asked = true), [{ type: 'mcp', tool: 'ask_lead', input: { question: 'Which colour?', options: ['Red', 'Blue'] }, required: true }])) }),
    ]);
    const id = await bench.addTask();
    const question = await waitFor('the question', () => bench.app.store.read.openQuestions({ projectId: bench.projectId })[0]);
    await waitFor('the end of its turn', () => bench.task(id).state === 'ready');
    bench.pass(60_000);
    const session = await lead();
    expect(bench.prompts(/Which colour\?/)).toHaveLength(1);
    expect(bench.task(id).state).toBe('ready');
    expect((await bench.call(session, 'get_board', {})).value.questions).toMatchObject([{ id: question.id, audience: 'lead', body: 'Which colour?' }]);

    expect(await bench.call(session, 'answer_worker', { questionId: question.id, answer: 'Blue' })).toMatchObject({ ok: true });
    expect(await bench.call(session, 'answer_worker', { questionId: question.id, answer: 'Red' })).toMatchObject({ ok: false });
    await bench.inState(id, 'review');
    expect(bench.prompts(/The Manager wrote:\n> Blue/)).toHaveLength(1);
    expect(bench.app.store.read.activeHolds({ projectId: bench.projectId }, Date.now())).toEqual([]);
  });

  it('has a worker read its changed task before its work is checked, and counts what the tools gave', async () => {
    let round = 0;
    const changed = Promise.withResolvers<void>();
    bench = await startTeam([
      manager(...idle),
      worker({
        type: 'next',
        steps: async () => {
          if (++round === 1) await changed.promise;
          return [write('a.txt', `Round ${round}\n`), { type: 'mcp', tool: 'get_task', input: {}, required: true }, submit(`Round ${round}`)];
        },
      }),
    ]);
    const id = await bench.addTask();
    await waitFor('its first turn', () => round === 1);
    await bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: 'lead', body: 'Hello', mode: 'queue' } });
    expect(await bench.call(await lead(), 'update_task', { taskId: id, brief: 'Do it in green' })).toMatchObject({ ok: true });
    // A conversation that has not begun yet takes the new text from the task.
    const isTold = bench.app.store.read.pendingMessages(bench.projectId, `task:${id}`).length > 0;
    changed.resolve();
    await bench.inState(id, 'review');
    const causes = bench.events('task.state').flatMap(({ payload }) => ((payload as { taskId: string }).taskId === id ? [(payload as { cause: string }).cause] : []));
    expect(isTold).toBe(true);
    expect(causes.filter(cause => cause.startsWith('submitted'))).toEqual(['submitted_unread', 'submitted']);
    // The reviewer reads the task as it is now, too.
    expect(bench.prompts(/Do it in green/).filter(prompt => !prompt.includes('Judge the change of task'))).toHaveLength(1);

    const turn = bench.app.store.read.lastTurn(bench.app.store.read.taskView(id)!.sessionId!)!;
    expect(turn.toolUse).toMatchObject({ get_task: { calls: 1, chars: expect.any(Number) }, submit_result: { calls: 1 } });
    expect(turn.toolUse.get_task!.chars).toBeGreaterThan(100);
    expect(turn.firstOutputAt).toBeGreaterThanOrEqual(turn.startedAt);
  });

  it('lets the Manager send a stopped task back twice, with the owner away, and not a third time', async () => {
    bench = await startTeam([manager(...idle), worker(say('I am done.'))]);
    const id = await bench.addTask();
    const answers = [];
    for (let round = 0; round < 3; round += 1) {
      await bench.inState(id, 'needs_owner');
      await bench.until('the word about it', () => bench.events('task.state').filter(({ payload }) => (payload as { to: string }).to === 'needs_owner').length > round);
      answers.push(await bench.call(await lead(), 'request_changes', { taskId: id, feedback: `Try ${round}: submit it` }));
    }
    expect(answers).toMatchObject([{ ok: true, value: { state: 'ready' } }, { ok: true, value: { note: expect.stringContaining('no more') } }, { ok: false, value: expect.stringContaining('only the owner') }]);
    expect(bench.task(id).state).toBe('needs_owner');
    for (const round of [0, 1]) expect(bench.prompts(new RegExp(`Try ${round}: submit it`)).length).toBeGreaterThan(0);
    expect(bench.prompts(/stopped\. You can have it go on: call request_changes/).length).toBeGreaterThan(0);
  });

  it.each(['late', 'paused'] as const)('shows the owner a question when the Manager is %s, and the first answer counts', async why => {
    let asked = false;
    bench = await startTeam([
      manager(...idle),
      worker({ type: 'next', steps: () => (asked ? [write('done.txt'), submit()] : ((asked = true), [{ type: 'mcp', tool: 'ask_lead', input: { question: 'Which colour?' }, required: true }])) }),
    ]);
    const { read } = bench.app.store;
    const id = await bench.addTask();
    const question = await waitFor('the question', () => read.openQuestions({ projectId: bench.projectId })[0]);
    await waitFor('the end of its turn', () => bench.task(id).state === 'ready');
    const session = await lead();
    if (why === 'late') bench.pass(DECIDES_MS + 1000);
    else {
      bench.app.store.tx(w => {
        w.updateProject(bench.projectId, { leadPausedReason: 'Three turns in a row' });
        w.emit({ type: 'lead.paused', payload: { projectId: bench.projectId, reason: 'Three turns in a row' }, projectId: bench.projectId, at: Date.now() });
      });
    }
    await waitFor('the owner to see it', () => read.question(question.id)?.audience === 'owner');
    expect(read.activeHolds({ projectId: bench.projectId }, Date.now())).toMatchObject([{ taskId: id, kind: 'owner_question' }]);

    if (why === 'late') expect(await bench.call(session, 'answer_worker', { questionId: question.id, answer: 'Blue' })).toMatchObject({ ok: true });
    else await bench.browser.call('answerQuestion', { params: { id: question.id }, body: { answer: 'Red' } });
    expect((await bench.browser.ask('answerQuestion', { params: { id: question.id }, body: { answer: 'Green' } })).status).not.toBe(200);
    await bench.inState(id, 'review');
  });

  it('approves only the commit that is there, more than once, and sends work back at most twice', async () => {
    let round = 0;
    bench = await startTeam([manager(...idle), worker({ type: 'next', steps: () => [write('a.txt', `Round ${++round}\n`), submit(`Round ${round}`)] })]);
    const id = await bench.addTask();
    const first = await bench.inState(id, 'review');
    const session = await lead();
    const diff = await bench.call(session, 'get_diff', { taskId: id });
    expect(diff.value).toMatchObject({ headSha: first.headSha, files: [{ path: 'a.txt', status: 'A' }], patch: expect.stringContaining('+Round 1') });
    for (let i = 0; i < 2; i++) expect(await bench.call(session, 'approve_task', { taskId: id, headSha: first.headSha })).toMatchObject({ ok: true });
    expect(bench.app.store.read.pendingApprovals({ taskId: id })).toHaveLength(1);

    const back = await bench.call(session, 'request_changes', { taskId: id, feedback: 'Again please' });
    expect(back.value).toMatchObject({ state: 'ready', correctivePassesLeft: 1 });
    expect(bench.app.store.read.pendingApprovals({ taskId: id })).toEqual([]);
    const second = await bench.until('the second round', () => bench.task(id).state === 'review' && bench.task(id).headSha !== first.headSha && bench.task(id));
    // A second look at only what is new, or at everything when the commit is none of this task.
    const later = await bench.call(session, 'get_diff', { taskId: id, since: first.headSha });
    expect(later.value).toMatchObject({ baseSha: first.headSha, headSha: second.headSha, patch: expect.stringMatching(/^-Round 1\n\+Round 2$/m) });
    expect(later.value).not.toHaveProperty('note');
    const whole = await bench.call(session, 'get_diff', { taskId: id, since: 'a'.repeat(40) });
    expect(whole.value).toMatchObject({ baseSha: first.baseSha, patch: expect.not.stringContaining('Round 1'), note: expect.stringMatching(/^This is the whole diff/) });
    expect(await bench.call(session, 'approve_task', { taskId: id, headSha: first.headSha })).toMatchObject({ ok: false });
    expect(await bench.call(session, 'approve_task', { taskId: id, headSha: second.headSha })).toMatchObject({ ok: true });
    await bench.call(session, 'request_changes', { taskId: id, feedback: 'Once more' });
    await bench.until('the third round', () => bench.task(id).state === 'review' && bench.task(id).headSha !== second.headSha);
    expect((await bench.call(session, 'request_changes', { taskId: id, feedback: 'No' })).value).toMatchObject({ state: 'needs_owner', correctivePassesLeft: 0 });
  });

  it('gives a new session on another provider the notes of an earlier one, and what an agent says about itself changes nothing', async () => {
    let first = true;
    bench = await startTeam([
      manager(say('Fine')),
      worker({ type: 'next', steps: () => (first ? ((first = false), [{ type: 'mcp', tool: 'save_note', input: { text: 'The zebra module must be built with flag X.' }, required: true }, write('a.txt'), submit()]) : [{ type: 'mcp', tool: 'search_notes', input: { query: 'zebra' }, saveAs: 'notes' }, write('b.txt'), submit()]) }),
    ]);
    const one = await bench.addTask();
    await bench.inState(one, 'review');
    const two = await bench.addTask({ title: 'Change the zebra module', role: 'frontend' });
    await bench.inState(two, 'review');
    const [turn] = bench.fakes.claude.turns.filter(({ request }) => request.access === 'write');
    expect(turn?.request.prompt).toContain('flag X');
    expect(turn?.calls.find(call => call.tool === 'search_notes')?.result).toMatchObject({ notes: [{ id: expect.any(String), by: 'Backend', taskId: one }] });
  });

  it('keeps notes for all projects as proposals, and redacts keys', async () => {
    bench = await startTeam([manager(...idle)]);
    const session = await lead();
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const saved = await bench.call(session, 'save_note', { text: `Use ${secret} everywhere`, everywhere: true });
    const { notes } = await bench.browser.call('listNotes', { query: {} });
    expect(notes.find(note => note.id === saved.value.id)).toMatchObject({ approved: false, text: expect.not.stringContaining(secret) });
    expect((await bench.call(session, 'search_notes', { query: 'everywhere' })).value.notes).toEqual([]);
  });

  it('refuses a call that arrives after the turn', async () => {
    bench = await startTeam([manager(...idle)]);
    const session = await lead();
    await bench.browser.call('interruptSession', { params: { id: session } });
    await waitFor('the end', () => !bench.app.store.read.runningTurn(session));
    expect(await bench.call(session, 'create_task', { title: 't', brief: 'b', acceptance: 'a', role: 'backend' })).toMatchObject({ ok: false, value: 'HTTP 401' });
    expect(bench.tasks()).toEqual([]);
  });
});
