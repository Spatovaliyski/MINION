import { AUTO_EFFORT, type GateRunView, type TaskDetail, type TaskView } from '@orc/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { failWith, type Answers } from '../../../testing/daemon';
import { openApp, settle } from '../../../testing/app';
import { resetViewport, setViewport } from '../../../testing/viewport';
import { account, approval, event, levels, message, model, overview, project, push, pushed, question, session, snapshot, T0, task } from '../../../testing/fixtures';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const ACTION = 'POST /api/tasks/t1/actions';

const detailOf = (row: TaskView, o: Partial<TaskDetail> = {}): TaskDetail => ({
  task: row,
  brief: 'Add a form',
  acceptance: 'You can sign in',
  baseSha: null,
  submissionSummary: null,
  report: null,
  handoff: null,
  gateRuns: [],
  sessions: [],
  questions: [],
  messages: [],
  ...o,
});
const diffOf = (headSha: string, o: object = {}) => ({
  baseSha: 'c'.repeat(40),
  headSha,
  files: [
    { path: 'src/form.ts', status: 'M', oldPath: null, added: 1, removed: 1 },
    { path: 'src/new.ts', status: 'A', oldPath: null, added: 1, removed: 0 },
  ],
  patch: '@@ -1 +1 @@\n-<b>old</b>\n+<b>new</b>\n',
  nextCursor: null,
  flags: [],
  ...o,
});
const run = (o: Partial<GateRunView> = {}): GateRunView => ({
  id: 'g1',
  taskId: 't1',
  phase: 'verify',
  gate: 'test',
  sha: OLD,
  configHash: 'h',
  status: 'failed',
  exitCode: 1,
  startedAt: T0,
  endedAt: T0 + 5000,
  ...o,
});

const review = task({ state: 'review', headSha: OLD, branch: 'orc/t1' });
const open = (row: TaskView, answers: Answers = {}, data: Parameters<typeof snapshot>[0] = {}, detail: Partial<TaskDetail> = {}) =>
  openApp('/projects/p1/board?task=t1', {
    'GET /api/projects/p1/snapshot': snapshot({ tasks: [row], ...data }),
    'GET /api/tasks/t1': detailOf(row, detail),
    'GET /api/tasks/t1/diff': diffOf(row.headSha ?? OLD),
    ...answers,
  });
/** Beside the page, or over it on a phone. */
const panel = () => within(screen.queryByRole('dialog') ?? screen.getByRole('complementary', { name: 'workspace.panel' }));
const button = (name: string) => panel().getByRole<HTMLButtonElement>('button', { name });
const show = async (view: string) => {
  fireEvent.click(panel().getByRole('radio', { name: `taskPanel.view.${view}` }));
  await settle();
};

afterEach(() => {
  resetViewport();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('TaskPanel', () => {
  it('should open from its address and leave it on close', async () => {
    const { router } = await open(review, {}, {}, { submissionSummary: 'Form added' });

    expect(panel().getByRole('heading', { level: 2 }).textContent).toBe('Build the login form');
    expect(panel().getByText('Add a form')).toBeTruthy();
    expect(panel().getByText('You can sign in')).toBeTruthy();
    expect(panel().getByText('Form added')).toBeTruthy();
    fireEvent.click(button('sidePanel.close'));
    await settle();

    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should count what the Manager decided, and say in the history who decided and why', async () => {
    const lead = { did: 'denied', reason: 'Not needed here' } as const;
    const decided = (id: string, o: object) => approval({ id, taskId: 't1', decidedAt: T0 + 9000, ...o });
    await open(review, {}, {}, {
      requests: [
        decided('r1', { status: 'denied', lead, detail: { kind: 'command', command: 'rm -rf $A', cwd: null } }),
        decided('r2', { status: 'allowed', lead: { did: 'passed_on', reason: 'Yours' } }),
        decided('r3', { status: 'expired', lead: { did: 'asked', reason: null } }),
        decided('r4', { decidedAt: null, lead: { did: 'asked', reason: null } }),
        decided('r5', { status: 'denied', unanswered: true, ownerUntil: T0, detail: { kind: 'command', command: 'rm -rf /', cwd: null, danger: { isCertain: true, why: 'system', target: '/' } } }),
      ],
    });
    expect(panel().getByText('taskPanel.decided_by_manager')).toBeTruthy();
    expect(panel().getByText('taskPanel.unanswered')).toBeTruthy();

    await show('history');
    expect(panel().getAllByText(/^taskPanel.history.request/).map(({ textContent }) => textContent)).toEqual(['manager_denied', 'owner_allowed', 'expired', 'nobody_denied'].map(key => `taskPanel.history.request.${key}`));
    expect(panel().getByText('rm -rf $A')).toBeTruthy();
    expect(within(panel().getByText('rm -rf /').parentElement!).getByText('needs.kind.danger')).toBeTruthy();
    expect(panel().getAllByText('needs.kind.danger')).toHaveLength(1);
    expect(panel().getByText('Not needed here')).toBeTruthy();
    expect(panel().getByText('taskPanel.history.passed_on')).toBeTruthy();
  });

  it.each([
    [['test'], 'taskPanel.checks.all'],
    [['test', 'app'], 'taskPanel.checks.passed taskPanel.checks.missing taskPanel.checks.at_merge'],
  ])('should say in the review what the checks %j have said so far', async (gates, text) => {
    const view = project({ config: { found: true, gates, hash: 'h', error: null } });
    await open(review, {}, { project: view }, { gateRuns: [run({ status: 'passed', exitCode: 0 })] });

    expect(panel().getByText(text)).toBeTruthy();
  });

  describe('a task that ends in a report', () => {
    const report = task({ kind: 'report', state: 'review' });
    const text = '## Cause\n\nThe index is **missing** <img src=x onerror=alert(1)>';
    const openReport = (o: Partial<TaskView> = {}, answers: Answers = {}) =>
      open({ ...report, ...o }, answers, {}, { submissionSummary: 'It is the index', report: { id: 'turn-1', text } });

    it('should show the report as safe Markdown and no view of changes or checks', async () => {
      await openReport();

      expect(panel().getByRole('heading', { name: 'Cause' })).toBeTruthy();
      expect(panel().getByText('missing').tagName).toBe('STRONG');
      expect(panel().queryByRole('img')).toBeNull();
      expect(within(panel().getByRole('group', { name: 'taskPanel.view.label' })).getAllByRole('radio').map(radio => radio.parentElement!.textContent)).toEqual(['taskPanel.view.task', 'taskPanel.view.history']);
      expect(panel().getByText('taskPanel.review_hint_report')).toBeTruthy();
      expect(panel().queryByRole('button', { name: 'taskPanel.action.approve' })).toBeNull();
    });

    it('should accept exactly the report on screen', async () => {
      const { daemon } = await openReport({}, { [ACTION]: report });
      fireEvent.click(button('taskPanel.action.accept'));
      await settle();

      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'accept_report', reportId: 'turn-1' } }]);
      expect(screen.getByText('taskPanel.action.accepted')).toBeTruthy();
    });

    it('should show the newer report when the one on screen is out of date', async () => {
      const { daemon } = await openReport({}, { [ACTION]: failWith('stale') });
      daemon.answers['GET /api/tasks/t1'] = detailOf(report, { report: { id: 'turn-2', text: 'Another cause' } });
      fireEvent.click(button('taskPanel.action.accept'));
      await settle();

      expect(panel().getByText('taskPanel.stale_report')).toBeTruthy();
      expect(panel().getByText('Another cause')).toBeTruthy();
      expect(panel().queryByText('taskPanel.stale')).toBeNull();
    });

    it('should send it back with words', async () => {
      const { daemon } = await openReport({}, { [ACTION]: report });
      fireEvent.click(button('taskPanel.action.changes'));
      fireEvent.change(panel().getByRole('textbox'), { target: { value: 'And the cache?' } });
      fireEvent.click(button('taskPanel.action.changes_send'));
      await settle();

      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'request_changes', message: 'And the cache?', reportId: 'turn-1' } }]);
    });

    it('should keep the report being read when a newer one arrives, and decide about neither until that is shown', async () => {
      const { daemon } = await openReport({}, { [ACTION]: report });
      fireEvent.click(button('taskPanel.action.changes'));
      fireEvent.change(panel().getByRole('textbox'), { target: { value: 'Claim 3 is wrong' } });
      const newer = { ...report, updatedAt: T0 + 1 };
      daemon.answers['GET /api/tasks/t1'] = detailOf(newer, { report: { id: 'turn-2', text: 'Another cause' } });

      act(() => daemon.sendEvents(event(11, 'task.updated', { task: newer })));
      // The panel asks for it again a moment after the event.
      expect(await panel().findByText('taskPanel.newer')).toBeTruthy();
      expect(panel().getByText('missing')).toBeTruthy();
      expect(panel().queryByText('Another cause')).toBeNull();
      expect(button('taskPanel.action.changes_send').disabled).toBe(true);
      fireEvent.click(button('taskPanel.action.back'));
      expect(button('taskPanel.action.accept').disabled).toBe(true);

      fireEvent.click(button('taskPanel.newer_show'));
      await settle();
      expect(panel().getByText('Another cause')).toBeTruthy();
      expect(panel().queryByText('taskPanel.newer')).toBeNull();
      fireEvent.click(button('taskPanel.action.accept'));
      await settle();
      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'accept_report', reportId: 'turn-2' } }]);
    });

    it('should not promise a branch when it is cancelled', async () => {
      await openReport();
      fireEvent.click(button('taskPanel.action.cancel'));

      expect(panel().getByText('taskPanel.action.cancel_report_question')).toBeTruthy();
    });

    it('should end as accepted, never as merged, and leave nothing to decide', async () => {
      await openReport({ state: 'accepted' });
      expect(panel().getByText('task.status.done')).toBeTruthy();
      expect(panel().queryByRole('group', { name: 'taskPanel.action.label' })).toBeNull();
      await show('history');

      expect(panel().getByText('taskPanel.history.accepted')).toBeTruthy();
      expect(panel().queryByText('taskPanel.history.merged')).toBeNull();
    });
  });

  describe('the model that was chosen for the task', () => {
    const accounts = [
      account({ models: [model('gpt-x', 'GPT X')] }),
      account({ id: 'c1', alias: 'Claude Work', provider: 'claude', models: [model('opus', 'Opus 5')] }),
    ];
    const openWith = (o: Partial<TaskView>, codex: string | null = 'auto') => {
      const bindings = [{ accountId: 'c1', rank: 0, model: 'auto' }, { accountId: 'a1', rank: 1, model: codex }];
      const role = { projectId: 'p1', name: review.role, title: 'Developer', access: 'write' as const, instructions: '', bindings, reportsTo: 'lead' as const, contacts: [], active: true };
      return open({ ...review, model: 'gpt-x', ...o }, { 'GET /api/overview': overview({ accounts }) }, { roles: [role] });
    };
    const shown = () => panel().queryByText(/taskPanel\.model/)?.textContent;

    it.each([
      ['on an account that has it', { accountId: 'a1' }, 'auto', 'taskPanel.model GPT X'],
      ['before the task has an account', { accountId: null }, 'auto', 'taskPanel.model GPT X'],
      ['on an account without it', { accountId: 'c1' }, 'auto', 'taskPanel.model taskPanel.model_usual (taskPanel.model_chosen GPT X)'],
      ['where the role has a fixed one now', { accountId: 'a1' }, 'gpt-y', 'taskPanel.model gpt-y (taskPanel.model_chosen GPT X)'],
      ['when nobody knows what it gets', { accountId: null }, null, undefined],
      ['after the task is over', { accountId: null, state: 'merged' }, 'auto', undefined],
    ] as const)('should be told truly %s', async (_, o, codex, expected) => {
      await openWith(o, codex);

      expect(shown()).toBe(expected);
    });
  });

  it.each([
    ['that its account uses', 'max', 'taskPanel.effort MAX'],
    ['and what runs instead', 'gone', 'taskPanel.effort taskPanel.effort_usual (taskPanel.model_chosen Gone)'],
    ['only when one was chosen', null, undefined],
  ])('should say the effort of the task %s', async (_, effort, expected) => {
    const accounts = [account({ models: [model('gpt-x', 'GPT X', { isDefault: true, efforts: levels('low', 'max') })] })];
    const role = { projectId: 'p1', name: review.role, title: 'Developer', access: 'write' as const, instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null, effort: AUTO_EFFORT }], reportsTo: 'lead' as const, contacts: [], active: true };
    await open({ ...review, accountId: 'a1', effort }, { 'GET /api/overview': overview({ accounts }) }, { roles: [role] });

    expect(panel().queryByText(/taskPanel\.effort/)?.textContent).toBe(expected);
  });

  it('should say nothing about a model when none was chosen', async () => {
    await open(review);

    expect(panel().queryByText(/taskPanel\.model/)).toBeNull();
  });

  it('should say what the task has used, and nothing before that is known', async () => {
    const { daemon } = await open(review);
    expect(panel().queryByText(/taskPanel\.usage/)).toBeNull();

    const usage = { inputTokens: 2000, cachedTokens: 41_000, cacheWriteTokens: 4000, outputTokens: 1000 };
    act(() => daemon.sendEvents(event(11, 'task.updated', { task: { ...review, usage } })));
    await settle();

    expect(panel().getByText('taskPanel.usage.reused')).toBeTruthy();
    expect(panel().getByText('taskPanel.usage.hint')).toBeTruthy();
  });

  it('should approve exactly the commit that was shown', async () => {
    const { daemon } = await open(review, { [ACTION]: review });

    fireEvent.click(button('taskPanel.action.approve'));
    await settle();

    expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'approve_merge', headSha: OLD } }]);
  });

  describe('with a remote', () => {
    const PUSH = 'GET /api/projects/p1/push';

    it('should approve and push at once when nothing else waits', async () => {
      const { daemon } = await open(review, { [ACTION]: review, [PUSH]: pushed() });
      fireEvent.click(button('push.approve'));
      await settle();

      const { headSha, remote } = pushed();
      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'approve_merge', headSha: OLD, push: { headSha, fromSha: headSha, remote } } }]);
      expect(screen.getByText('push.approved')).toBeTruthy();
    });

    it('should show what goes along before it approves and pushes', async () => {
      const { daemon } = await open(review, { [ACTION]: review, [PUSH]: push() });
      fireEvent.click(button('push.approve'));
      expect(panel().getByText('push.not_made')).toBeTruthy();
      expect(daemon.changes()).toEqual([]);
      fireEvent.click(button('push.approve'));
      await settle();

      expect(daemon.changes()).toMatchObject([{ body: { action: 'approve_merge', push: { headSha: push().headSha, fromSha: push().list.fromSha } } }]);
    });

    it('should let the Manager push this task, and take that back', async () => {
      const { daemon } = await open(review, { [ACTION]: review, [PUSH]: push() });
      const control = () => panel().getByRole<HTMLInputElement>('switch', { name: 'push.allow' });
      fireEvent.click(control());
      await settle();
      act(() => daemon.sendEvents(event(11, 'task.updated', { task: { ...review, mayPush: true } })));
      await settle();
      expect(control().checked).toBe(true);
      fireEvent.click(control());
      await settle();

      expect(daemon.changes().map(({ body }) => body)).toEqual([{ action: 'allow_push', allowed: true }, { action: 'allow_push', allowed: false }]);
    });

    it.each([
      ['merged and waits', task({ state: 'merged' }), push(), 'push.place.waits', true],
      ['merged and pushed', task({ state: 'merged' }), pushed(), 'push.place.pushed', false],
      ['cancelled', task({ state: 'cancelled' }), push(), null, false],
    ])('should say where the work of a task is that is %s', async (_, row, view, place, canAllow) => {
      await open(row, { [PUSH]: view });
      expect(place === null || panel().getByText(place)).toBeTruthy();
      expect(panel().queryByRole('switch', { name: 'push.allow' }) !== null).toBe(canAllow);
    });

    it('should ask for nothing where work goes online by itself', async () => {
      await open(review, { [PUSH]: push() }, { project: project({ pushPolicy: 'auto' }) });
      expect(panel().queryByRole('button', { name: 'push.approve' })).toBeNull();
      expect(panel().queryByRole('switch', { name: 'push.allow' })).toBeNull();
    });
  });

  it('should not approve work that arrived while the older one was on screen', async () => {
    const { daemon } = await open(review, { [ACTION]: review });
    const newer = { ...review, headSha: NEW, updatedAt: T0 + 1 };
    daemon.answers['GET /api/tasks/t1'] = detailOf(newer);

    act(() => daemon.sendEvents(event(11, 'task.updated', { task: newer })));
    await settle();
    expect(button('taskPanel.action.approve').disabled).toBe(true);
    expect(panel().getByText('taskPanel.newer')).toBeTruthy();

    fireEvent.click(button('taskPanel.newer_show'));
    await settle();
    fireEvent.click(button('taskPanel.action.approve'));
    await settle();
    expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'approve_merge', headSha: NEW } }]);
  });

  it('should show the newest work when the daemon calls the approval stale', async () => {
    const { daemon } = await open(review, { [ACTION]: failWith('stale') });
    const newer = { ...review, headSha: NEW, updatedAt: T0 + 1 };
    daemon.answers['GET /api/tasks/t1'] = detailOf(newer);
    daemon.answers['GET /api/tasks/t1/diff'] = diffOf(NEW);

    fireEvent.click(button('taskPanel.action.approve'));
    await settle();
    act(() => daemon.sendEvents(event(11, 'task.updated', { task: newer })));
    await settle();

    expect(panel().getByText('taskPanel.stale')).toBeTruthy();
    expect(panel().getByRole('region', { name: 'taskPanel.changes.patch_all' })).toBeTruthy();
    expect(button('taskPanel.action.approve').disabled).toBe(false);
  });

  it('should send work back only with words', async () => {
    const { daemon } = await open(review, { [ACTION]: review });

    fireEvent.click(button('taskPanel.action.changes'));
    expect(button('taskPanel.action.changes_send').disabled).toBe(true);
    fireEvent.change(panel().getByLabelText('taskPanel.action.changes_label'), { target: { value: ' Bigger button ' } });
    fireEvent.click(button('taskPanel.action.changes_send'));
    await settle();

    expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'request_changes', message: 'Bigger button' } }]);
  });

  it('should ask before cancelling', async () => {
    const { daemon } = await open(task({ state: 'running' }), { [ACTION]: review });

    fireEvent.click(button('taskPanel.action.cancel'));
    expect(daemon.changes()).toEqual([]);
    fireEvent.click(button('taskPanel.action.cancel_keep'));
    fireEvent.click(button('taskPanel.action.cancel'));
    fireEvent.click(button('taskPanel.action.cancel'));
    await settle();

    expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'cancel' } }]);
  });

  it.each([
    ['running', task({ state: 'running' }), ['cancel']],
    ['needs_owner', task({ state: 'needs_owner' }), ['cancel', 'retry']],
    ['merging with its commit made', task({ state: 'merging', mergeSha: NEW }), []],
    ['cancelled with a branch', task({ state: 'cancelled', branch: 'orc/t1' }), ['discard']],
    ['merged', task({ state: 'merged' }), ['take_back']],
    ['closed', task({ state: 'closed', branch: 'orc/t1' }), []],
    ['in review without a commit', task({ state: 'review' }), ['cancel', 'changes', 'close']],
  ])('should offer only what is possible while %s', async (_, row, expected) => {
    await open(row);
    const offered = panel()
      .queryAllByRole('button')
      .map(element => element.textContent)
      .filter(text => text?.startsWith('taskPanel.action.'));
    expect(offered).toEqual(expected.map(name => `taskPanel.action.${name}`));
  });

  it('should show the changes as plain text, by file and page by page', async () => {
    const { daemon, container } = await open(review, {
      'GET /api/tasks/t1/diff': ({ url }: { url: URL }) => {
        if (url.searchParams.get('path')) return diffOf(OLD, { patch: '@@ -0,0 +1 @@\n+only this\n' });
        return url.searchParams.get('cursor') ? diffOf(OLD, { patch: '+second page\n' }) : diffOf(OLD, { nextCursor: 'c1' });
      },
    });
    await show('changes');
    expect(panel().getByText(/<b>new<\/b>/)).toBeTruthy();
    expect(container.querySelector('[role="region"] b')).toBeNull();

    fireEvent.click(button('taskPanel.changes.more'));
    await settle();
    expect(panel().getByText(/second page/)).toBeTruthy();
    expect(panel().queryByRole('button', { name: 'taskPanel.changes.more' })).toBeNull();

    fireEvent.click(panel().getByRole('button', { name: /src\/new\.ts/ }));
    await settle();
    expect(panel().getByText(/only this/)).toBeTruthy();
    expect(panel().queryByText(/second page/)).toBeNull();
    expect(daemon.calls.filter(({ call }) => call.endsWith('/diff'))).toHaveLength(3);
  });

  describe('comments on lines', () => {
    const PATCH = '--- a/src/form.ts\n+++ b/src/form.ts\n@@ -4,2 +4,2 @@\n same\n-old\n+new\n';
    const answers = (patch = PATCH): Answers => ({ [ACTION]: review, 'GET /api/tasks/t1/diff': diffOf(OLD, { patch }) });
    const numbers = () => panel().queryAllByRole('button', { name: /^taskPanel\.comments\.on/ });
    const boxes = () => panel().queryAllByRole<HTMLTextAreaElement>('textbox', { name: /^taskPanel\.comments\.on/ });
    const comment = (line: number, value: string) => {
      fireEvent.click(numbers()[line]!);
      fireEvent.change(boxes().at(-1)!, { target: { value } });
    };

    it('should send all of them back together with the general words', async () => {
      const { daemon } = await open(review, answers());
      await show('changes');
      comment(1, 'Why?');
      comment(2, 'Use a constant');

      fireEvent.click(button('taskPanel.action.changes_comments'));
      expect(within(panel().getByRole('list', { name: 'taskPanel.comments.list' })).getAllByRole('listitem')).toHaveLength(2);
      fireEvent.change(panel().getByLabelText('taskPanel.action.changes_label_comments'), { target: { value: 'Nearly' } });
      fireEvent.click(button('taskPanel.action.changes_send'));
      await settle();

      const message = [
        'Nearly',
        'Comments on lines of commit aaaaaaa:',
        'src/form.ts, removed line 5 of the old file:\n> -old\nWhy?',
        'src/form.ts, line 5:\n> +new\nUse a constant',
      ].join('\n\n');
      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'request_changes', message } }]);
      expect(boxes()).toEqual([]);
      expect(button('taskPanel.action.changes')).toBeTruthy();
    });

    it('should keep them when sending fails and while the panel is closed', async () => {
      const { router } = await open(review, { ...answers(), [ACTION]: failWith('internal') });
      await show('changes');
      comment(0, 'Why?');
      fireEvent.click(button('taskPanel.action.changes_comments'));
      fireEvent.click(button('taskPanel.action.changes_send'));
      await settle();
      fireEvent.click(button('sidePanel.close'));
      await settle();

      await act(() => router.navigate('/projects/p1/board?task=t1'));
      await settle();
      await show('changes');

      expect(boxes().map(box => box.value)).toEqual(['Why?']);
    });

    it('should not count one without words, and take one away again', async () => {
      await open(review, answers());
      await show('changes');
      fireEvent.click(numbers()[0]!);
      expect(document.activeElement).toBe(boxes()[0]);
      expect(button('taskPanel.action.changes')).toBeTruthy();

      fireEvent.change(boxes()[0]!, { target: { value: 'Why?' } });
      expect(button('taskPanel.action.changes_comments')).toBeTruthy();
      fireEvent.click(button('taskPanel.comments.remove'));

      expect(boxes()).toEqual([]);
      expect(button('taskPanel.action.changes')).toBeTruthy();
      expect(document.activeElement).toBe(numbers()[0]);
    });

    it('should leave a comment with Escape and keep its words', async () => {
      await open(review, answers());
      await show('changes');
      comment(0, 'Why?');

      // False when the default was prevented, which here would be closing the panel.
      expect(fireEvent.keyDown(boxes()[0]!, { key: 'Escape' })).toBe(false);
      expect(boxes()[0]!.value).toBe('Why?');
      expect(document.activeElement).toBe(numbers()[0]);
    });

    it('should move between the lines with the arrow keys', async () => {
      await open(review, answers());
      await show('changes');
      expect(numbers().map(number => number.tabIndex)).toEqual([0, -1, -1]);
      numbers()[0]!.focus();

      fireEvent.keyDown(numbers()[0]!, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(numbers()[1]);
      fireEvent.keyDown(numbers()[1]!, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(numbers()[0]);
    });

    it('should ask before approving without them', async () => {
      const { daemon } = await open(review, answers());
      await show('changes');
      comment(0, 'Why?');

      fireEvent.click(button('taskPanel.action.approve'));
      expect(panel().getByText('taskPanel.action.approve_question')).toBeTruthy();
      expect(daemon.changes()).toEqual([]);
      fireEvent.click(button('taskPanel.action.approve'));
      await settle();

      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'approve_merge', headSha: OLD } }]);
    });

    it('should not ask again after the comment it was about is gone', async () => {
      await open(review, answers());
      await show('changes');
      comment(0, 'Why?');
      fireEvent.click(button('taskPanel.action.approve'));

      fireEvent.click(button('taskPanel.comments.remove'));
      comment(1, 'Keep this');

      expect(panel().queryByText('taskPanel.action.approve_question')).toBeNull();
    });

    it('should keep one on an earlier commit out of the newer changes, but still send it', async () => {
      const { daemon } = await open(review, answers());
      await show('changes');
      comment(2, 'Use a constant');
      const newer = { ...review, headSha: NEW, updatedAt: T0 + 1 };
      daemon.answers['GET /api/tasks/t1'] = detailOf(newer);
      daemon.answers['GET /api/tasks/t1/diff'] = diffOf(NEW, { patch: PATCH });

      act(() => daemon.sendEvents(event(11, 'task.updated', { task: newer })));
      await settle();
      fireEvent.click(button('taskPanel.newer_show'));
      await settle();

      expect(boxes()).toEqual([]);
      fireEvent.click(button('taskPanel.action.changes_comments'));
      expect(panel().getByText(/taskPanel\.comments\.earlier/)).toBeTruthy();
    });

    it('should go along when a stopped task is tried again', async () => {
      const { daemon } = await open({ ...review, state: 'needs_owner' }, answers());
      await show('changes');
      comment(2, 'Use a constant');
      fireEvent.click(button('taskPanel.action.retry_comments'));
      fireEvent.click(button('taskPanel.action.retry'));
      await settle();

      expect(daemon.changes()[0]?.body).toMatchObject({ action: 'resolve', message: expect.stringContaining('Use a constant') });
    });

    it('should not begin while the agent works, and say that existing ones are kept', async () => {
      const { daemon } = await open(review, answers());
      await show('changes');
      comment(0, 'Why?');
      const running = { ...review, state: 'running' as const, updatedAt: T0 + 1 };
      daemon.answers['GET /api/tasks/t1'] = detailOf(running);

      act(() => daemon.sendEvents(event(11, 'task.updated', { task: running })));
      await settle();

      expect(numbers()).toEqual([]);
      expect(boxes().map(box => box.value)).toEqual(['Why?']);
      expect(panel().getByText('taskPanel.comments.kept')).toBeTruthy();
    });

    it('should not send more than the daemon takes', async () => {
      await open(review, answers());
      await show('changes');
      comment(0, 'Why?');
      fireEvent.click(button('taskPanel.action.changes_comments'));
      fireEvent.change(panel().getByLabelText('taskPanel.action.changes_label_comments'), { target: { value: 'x'.repeat(20_000) } });

      expect(button('taskPanel.action.changes_send').disabled).toBe(true);
      expect(panel().getByText('taskPanel.action.too_long')).toBeTruthy();
    });
  });

  it('should say that there are no changes before the first commit', async () => {
    const { daemon } = await open(task({ state: 'running' }));
    await show('changes');
    expect(panel().getByText('taskPanel.changes.none')).toBeTruthy();
    expect(daemon.calls.some(({ call }) => call.endsWith('/diff'))).toBe(false);
  });

  it('should open the output of a failed check', async () => {
    await open(review, { 'GET /api/gate-runs/g1/log': { run: run(), lines: ['1 test failed'], truncated: true } }, { gateRuns: [run()] });
    await show('checks');
    expect(panel().getByText('1 test failed')).toBeTruthy();
    expect(panel().getByText('taskPanel.checks.log_cut')).toBeTruthy();
    expect(panel().getByText('taskPanel.checks.status.failed')).toBeTruthy();
  });

  it('should explain flags in words', async () => {
    await open({ ...review, flags: [{ kind: 'tests_removed', path: 'src/form.test.ts' }] });
    expect(panel().getByText(/taskPanel\.flags\.kind\.tests_removed/).textContent).toContain('src/form.test.ts');
  });

  it('should let the owner answer and allow right here', async () => {
    await open(task({ state: 'running' }), {}, { questions: [question()], approvals: [approval({ taskId: 't1' })] });
    expect(panel().getByText('Which database?')).toBeTruthy();
    expect(button('needs.allow')).toBeTruthy();
  });

  it('should say who was asked instead of the owner', async () => {
    await open(task({ state: 'ready' }), {}, { questions: [question({ audience: 'lead', askedBy: 'task:t1' }), question({ id: 'q2', audience: 'lead', askedRole: 'designer', askedBy: 'task:t1' })] });
    expect(panel().getByText('needs.asked_manager')).toBeTruthy();
    expect(panel().getByText('needs.asked_role')).toBeTruthy();
  });

  it('should follow what happens to the task', async () => {
    const { daemon } = await open(task({ state: 'running' }));
    const done = { ...review, updatedAt: T0 + 9 };
    daemon.answers['GET /api/tasks/t1'] = detailOf(done, { submissionSummary: 'All done' });

    act(() => daemon.sendEvents(event(11, 'task.state', { task: done, from: 'running', event: 'gates_passed' } as never)));

    await waitFor(
      () => {
        expect(panel().getByText('All done')).toBeTruthy();
        expect(button('taskPanel.action.approve')).toBeTruthy();
      },
      // Far more than it needs, because a busy PC is slow.
      { timeout: 10_000 },
    );
  });

  it('should list what happened, newest first', async () => {
    await open(review, {}, { sessions: [session({ id: 's2', taskId: 't1', createdAt: T0 + 1000 })], gateRuns: [run({ endedAt: T0 + 9000 })] }, { messages: [message({ taskId: 't1', body: 'Please hurry', createdAt: T0 + 5000 })] });
    await show('history');
    const rows = panel().getAllByRole('listitem').map(row => row.textContent);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain('taskPanel.history.check');
    expect(rows[1]).toContain('Please hurry');
    expect(rows[2]).toContain('taskPanel.history.started');
    expect(rows[3]).toContain('taskPanel.history.created');
  });

  it('should show the pictures of the task and of its messages', async () => {
    const picture = (id: string) => ({ id, type: 'image/png' as const, bytes: 40 });
    await open(review, {}, {}, { pictures: [picture('one')], messages: [message({ taskId: 't1', body: '', createdAt: T0, pictures: [picture('two')] })] });
    const sources = () => panel().getAllByRole('img', { name: 'common.pictures.nth' }).map(img => img.getAttribute('src'));
    expect(sources()).toEqual(['/api/pictures/one']);
    await show('history');
    expect(sources()).toEqual(['/api/pictures/two']);
  });

  it('should let a task go on without a cancelled one', async () => {
    const row = task({ dependsOn: ['t0', 't2'] });
    const { daemon } = await open(row, { 'PATCH /api/tasks/t1': row }, { tasks: [row, task({ id: 't0', title: 'Schema', state: 'cancelled' }), task({ id: 't2', title: 'Colours' })] });

    // Nobody's move, so grey as everywhere else and not the red of something broken.
    expect(panel().getByText('task.status.cancelled').parentElement!.classList).toContain('nobody');
    fireEvent.click(button('taskPanel.drop_dependency'));
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/tasks/t1', body: { dependsOn: ['t2'] } }]);
  });

  describe('without a changed file', () => {
    const unchanged = task({ state: 'review', branch: 'orc/t1' });

    it('should say that nothing was checked and show no changes or checks', async () => {
      setViewport(390);
      const { daemon } = await open(unchanged, {}, {}, { submissionSummary: 'Nothing to fix' });

      expect(panel().getByText('taskPanel.unchanged_hint')).toBeTruthy();
      expect(panel().getByText('Nothing to fix')).toBeTruthy();
      expect(panel().queryByText('taskPanel.summary_hint')).toBeNull();
      expect(panel().queryByText(/taskPanel\.review_hint/)).toBeNull();
      expect(within(panel().getByRole('group', { name: 'taskPanel.view.label' })).getAllByRole('radio').map(radio => radio.getAttribute('value'))).toEqual(['task', 'history']);
      expect(panel().queryByRole('button', { name: 'taskPanel.action.approve' })).toBeNull();
      expect(daemon.calls.some(({ call }) => call.endsWith('/diff'))).toBe(false);
    });

    it('should accept and close it', async () => {
      setViewport(390);
      const { daemon } = await open(unchanged, { [ACTION]: unchanged });

      button('taskPanel.action.close').focus();
      expect(document.activeElement).toBe(button('taskPanel.action.close'));
      fireEvent.click(button('taskPanel.action.close'));
      await settle();

      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'close' } }]);
      expect(screen.getByText('taskPanel.action.closed')).toBeTruthy();
    });

    it('should say what to do when its folder has changed since', async () => {
      await open(unchanged, { [ACTION]: failWith('conflict') });

      fireEvent.click(button('taskPanel.action.close'));
      await settle();

      expect(screen.getByText('taskPanel.action.close_refused')).toBeTruthy();
      expect(screen.queryByText('errors.specific.conflict')).toBeNull();
    });

    it('should still send it back with words, and give the focus back', async () => {
      const { daemon } = await open(unchanged, { [ACTION]: unchanged });

      fireEvent.click(button('taskPanel.action.changes'));
      expect(document.activeElement).toBe(panel().getByLabelText('taskPanel.action.changes_label'));
      fireEvent.click(button('taskPanel.action.back'));
      expect(document.activeElement).toBe(button('taskPanel.action.cancel'));
      fireEvent.click(button('taskPanel.action.changes'));
      fireEvent.change(panel().getByLabelText('taskPanel.action.changes_label'), { target: { value: 'Fix it anyway' } });
      fireEvent.click(button('taskPanel.action.changes_send'));
      await settle();

      expect(daemon.changes()).toEqual([{ call: ACTION, body: { action: 'request_changes', message: 'Fix it anyway' } }]);
    });

    it('should leave the changes when a newer submission changed nothing', async () => {
      const { daemon } = await open(task({ state: 'running' }));
      await show('changes');
      const done = { ...unchanged, updatedAt: T0 + 9 };
      daemon.answers['GET /api/tasks/t1'] = detailOf(done);

      act(() => daemon.sendEvents(event(11, 'task.state', { task: done, from: 'verifying', event: 'nothing_changed' } as never)));
      await settle(400);

      expect(panel().queryByText('taskPanel.changes.none')).toBeNull();
      expect(panel().getByText('Add a form')).toBeTruthy();
    });

    it('should show a closed one as closed, never as merged', async () => {
      await open(task({ state: 'closed' }));

      expect(panel().getByText('task.status.closed')).toBeTruthy();
      expect(panel().getByText('board.line.closed')).toBeTruthy();
      expect(panel().queryByRole('radio', { name: 'taskPanel.view.checks' })).toBeNull();
      await show('history');
      expect(panel().getByText('taskPanel.history.closed')).toBeTruthy();
      expect(panel().queryByText('taskPanel.history.merged')).toBeNull();
    });

    it('should show a closed dependency as closed and not stuck', async () => {
      const row = task({ dependsOn: ['t0'] });
      await open(row, {}, { tasks: [row, task({ id: 't0', title: 'Schema', state: 'closed' })] });

      expect(panel().getByText('task.status.closed')).toBeTruthy();
      expect(panel().queryByText('taskPanel.depends_cancelled')).toBeNull();
    });
  });

  it('should show what the agent has changed so far while it works, and never as something to approve', async () => {
    const TREE = 'd'.repeat(40);
    const { daemon } = await open(
      task({ state: 'running', headSha: OLD, branch: 'orc/t1', worktree: '/work/t1', facts: { headSha: OLD, baseSha: NEW, files: [], fileCount: 2, added: 30, removed: 4, ahead: 1, behind: 3, conflicts: ['src/form.ts'] } }),
      { 'GET /api/tasks/t1/work': { ...diffOf(TREE), patch: '@@ -1 +1 @@\n-old\n+half done\n' } },
    );
    const facts = within(document.querySelector<HTMLElement>('[aria-label="facts.workspace"]')!);
    for (const name of ['branch', 'changes', 'conflicts', 'behind', 'folder']) expect(facts.getByText(`facts.${name}`)).toBeTruthy();

    await show('changes');
    expect(panel().getByText('taskPanel.changes.draft')).toBeTruthy();
    expect(panel().getByText(/half done/)).toBeTruthy();
    expect(panel().queryByRole('button', { name: 'taskPanel.action.approve' })).toBeNull();

    fireEvent.click(panel().getByRole('radio', { name: 'taskPanel.changes.handed_in' }));
    await settle();
    expect(panel().queryByText('taskPanel.changes.draft')).toBeNull();
    expect(panel().queryByText(/half done/)).toBeNull();
    expect(daemon.changes()).toEqual([]);
  });

  it('should say why a changed file with secrets has no lines', async () => {
    const files = [{ path: '.env', oldPath: null, status: 'M', added: 2, removed: 1 }];
    await open(task({ state: 'running', headSha: null, branch: 'orc/t1', worktree: '/work/t1' }), { 'GET /api/tasks/t1/work': { ...diffOf('d'.repeat(40)), files, patch: '' } });
    await show('changes');
    expect(panel().getByText('taskPanel.changes.secret')).toBeTruthy();
  });

  it('should lie over the page where there is no room beside it', async () => {
    setViewport(1000);
    await open(review);
    expect(within(screen.getByRole('dialog', { name: 'Build the login form' })).getByText('Add a form')).toBeTruthy();
  });

  it('should say so when the task is gone, and offer another try when loading failed', async () => {
    const { daemon } = await open(review, { 'GET /api/tasks/t1': failWith('internal') });
    expect(panel().getByText('taskPanel.failed')).toBeTruthy();

    daemon.answers['GET /api/tasks/t1'] = failWith('not_found');
    fireEvent.click(button('taskPanel.try_again'));
    await settle();

    expect(panel().getByText('taskPanel.not_found')).toBeTruthy();
  });
});
