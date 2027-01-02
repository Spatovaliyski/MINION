import { NEW_TASK, paths } from 'utils/paths';
import { AUTO_EFFORT } from '@orc/contracts';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { failWith, type Answers } from '../../../testing/daemon';
import { openApp, settle } from '../../../testing/app';
import { account, approval, event, hold, levels, linked, machine, model, note, overview, project, push, pushed, question, session, snapshot, T0, task } from '../../../testing/fixtures';
import { modelsIn, pickModel } from '../../../testing/modelMenu';
import { pngFile } from '../../../testing/pictures';
import { setViewport } from '../../../testing/viewport';

const role = (name: string, title: string, bindings = [{ accountId: 'a1', rank: 0, model: null as string | null }]) => ({
  projectId: 'p1',
  name,
  title,
  access: 'write' as const,
  active: true,
  instructions: '',
  bindings,
});
const roles = [{ ...role('lead', 'Manager'), access: 'read' as const }, role('developer', 'Developer'), role('tester', 'Tester', [])];

const open = (data: Parameters<typeof snapshot>[0], answers: Answers = {}) =>
  openApp('/projects/p1/board', { 'GET /api/projects/p1/snapshot': snapshot({ roles, ...data }), ...answers });
// Every column's name is the same key in tests, so it is found by its title.
const region = (name: string) => screen.getAllByRole('region').find(element => within(element).queryByText(`board.column.${name}`))!;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Board', () => {
  it('should show each task with its role, account and what happens', async () => {
    await open({
      tasks: [task({ role: 'developer', state: 'running', sessionId: 's2', accountId: 'a1', correctivePasses: 1, dependsOn: ['t0'] }), task({ id: 't0', title: 'Schema', state: 'merged' })],
      sessions: [session({ id: 's2', taskId: 't1', runningTurn: { id: 'x', startedAt: T0 }, todo: { turnId: 'x', steps: [{ text: 'Writes the form', state: 'doing' }] } })],
    });

    const card = screen.getByRole('link', { name: 'Build the login form' }).closest('article')!;
    expect(card.textContent).toContain('Developer');
    expect(card.textContent).toContain('Codex Work');
    expect(card.textContent).toContain('todo.line');
    expect(card.textContent).toContain('board.working_for');
    expect(card.textContent).toContain('board.sent_back');
    // What it built on is done, so there is nothing to know about it.
    expect(card.textContent).not.toContain('board.depends');
    expect(card.textContent).toContain('task.status.working');
    expect(region('working').contains(card)).toBe(true);
    expect(screen.getByText('board.subtitle_workers')).toBeTruthy();
    // Nothing can be done with one at work, here or anywhere else on the board.
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('should open a task that needs you from the button on its card', async () => {
    const { router } = await open({
      tasks: [task({ state: 'running' })],
      approvals: [approval({ taskId: 't1' })],
    });

    const card = within(region('needs_you')).getByRole('link', { name: 'Build the login form' }).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: 'board.action.decide' }));
    await settle();

    expect(router.state.location.search).toBe('?task=t1');
  });

  describe('what waits to be pushed', () => {
    const PUSH = 'GET /api/projects/p1/push';
    const SEND = 'POST /api/projects/p1/push';
    const merged = [task({ state: 'merged' }), task({ id: 't2', title: 'Older', state: 'merged' })];
    const cardOf = (title: string) => screen.getByRole('link', { name: title }).closest('article')!.textContent;
    const press = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name }));
      await settle();
    };

    it('should say where merged work is, and push exactly what it has shown', async () => {
      const { daemon } = await open({ tasks: merged }, { [PUSH]: push(), [SEND]: push({ state: 'pushing' }) });
      expect(cardOf('Build the login form')).toContain('push.place.waits');
      expect(cardOf('Older')).toContain('push.place.pushed');
      expect(screen.getByText('push.waits')).toBeTruthy();

      await press('push.open');
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText('Fix <b>it</b> myself')).toBeTruthy();
      expect(dialog.getByText('push.others')).toBeTruthy();
      expect(daemon.changes()).toEqual([]);
      fireEvent.click(dialog.getByRole('button', { name: 'push.confirm' }));
      await settle();

      const { headSha, list, remote } = push();
      expect(daemon.changes()).toEqual([{ call: SEND, body: { headSha, fromSha: list.fromSha, remote } }]);
      expect(screen.getByText('push.pushing')).toBeTruthy();

      daemon.answers[PUSH] = pushed();
      act(() => daemon.sendEvents(event(11, 'push.changed', { projectId: 'p1' })));
      await settle();
      expect(cardOf('Build the login form')).toContain('push.place.pushed');
      expect(screen.queryByText('push.waits')).toBeNull();
    });

    it('should not call work pushed before it is known where it is', async () => {
      const { daemon } = await open({ tasks: [task({ state: 'merging' })] }, { [PUSH]: pushed() });
      let answer = (_: unknown) => {};
      daemon.answers[PUSH] = () => new Promise(resolve => (answer = resolve));
      act(() => daemon.sendEvents(event(11, 'task.state', { task: task({ state: 'merged' }), from: 'merging' } as never)));
      await settle();
      expect(cardOf('Build the login form')).not.toContain('push.place');

      answer(push());
      await settle();
      expect(cardOf('Build the login form')).toContain('push.place.waits');
    });

    it('should say why a push did not work, with a way to try again', async () => {
      await open({ tasks: merged }, { [PUSH]: push({ state: 'failed', failure: { problem: 'refused', detail: 'remote: <b>protected</b>', at: T0 } }) });
      expect(screen.getByText('push.problem.refused')).toBeTruthy();
      expect(screen.getByText('remote: <b>protected</b>')).toBeTruthy();
      await press('push.try_again');
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('should say why there is nothing to push to', async () => {
      await open({ tasks: merged }, { [PUSH]: push({ remote: null, problem: 'no_remote' }) });
      expect(screen.getByText('push.problem.no_remote')).toBeTruthy();
      expect(cardOf('Older')).toContain('push.place.here');
      expect(screen.queryByRole('button', { name: 'push.open' })).toBeNull();
    });
  });

  it('should name no account once a task is over', async () => {
    await open({ tasks: [task({ role: 'developer', state: 'merged', accountId: 'a1' })] });

    const card = screen.getByRole('link', { name: 'Build the login form' }).closest('article')!;
    expect(card.textContent).toContain('Developer');
    expect(card.textContent).not.toContain('Codex Work');
  });

  it('should say what the checking lane is for only while the Manager reviews', async () => {
    await open({ tasks: [task()] });
    expect(within(region('checking')).getByText('board.checking_empty')).toBeTruthy();

    cleanup();
    await open({ project: project({ leadReviews: false }), tasks: [task()] });
    expect(screen.queryByText('board.checking_empty')).toBeNull();
  });

  it('should have work under review in the same column as its checks', async () => {
    await open({ tasks: [task({ state: 'review' }), task({ id: 't2', title: 'Form', state: 'verifying' })] });

    const card = within(region('checking')).getByRole('link', { name: 'Build the login form' }).closest('article')!;
    expect(card.textContent).toContain('task.status.review');
    expect(within(region('checking')).getByRole('link', { name: 'Form' })).toBeTruthy();
  });

  describe('the backlog', () => {
    const PATCH = 'PATCH /api/tasks/t1';
    const pressMenu = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'board.card.menu' }));
      fireEvent.click(screen.getByRole('menuitem', { name }));
      await settle();
    };

    it('should be there only while something is in it, and a task goes there from its menu', async () => {
      const { daemon } = await open({ tasks: [task({ state: 'ready' })] }, { [PATCH]: task({ state: 'ready', backlog: true }) });
      expect(screen.queryByText('board.column.backlog')).toBeNull();

      await pressMenu('board.card.to_backlog');
      expect(daemon.changes()).toEqual([{ call: PATCH, body: { backlog: true } }]);
      act(() => daemon.sendEvents(event(11, 'task.updated', { task: task({ state: 'ready', backlog: true }) })));
      await settle();
      expect(within(region('backlog')).getByRole('link', { name: 'Build the login form' })).toBeTruthy();
    });

    it('should start a task from its card', async () => {
      const { daemon } = await open({ tasks: [task({ state: 'ready', backlog: true })] }, { [PATCH]: task({ state: 'ready' }) });
      fireEvent.click(within(region('backlog')).getByRole('button', { name: 'board.start' }));
      await settle();
      expect(daemon.changes()).toEqual([{ call: PATCH, body: { backlog: false } }]);
    });

    it('should take a card that is dragged there, and show the empty column for that', async () => {
      const { daemon } = await open({ tasks: [task({ state: 'ready' }), task({ id: 't2', title: 'Form', state: 'running' })] }, { [PATCH]: task({ state: 'ready', backlog: true }) });
      const row = (name: string) => screen.getByRole('link', { name }).closest('li')!;
      const dataTransfer = { setData: vi.fn() };
      expect(row('Form').draggable).toBe(false);

      fireEvent.dragStart(row('Build the login form'), { dataTransfer });
      await screen.findByText('board.drop');
      fireEvent.drop(region('backlog'), { dataTransfer });
      await settle();
      expect(daemon.changes()).toEqual([{ call: PATCH, body: { backlog: true } }]);
      expect(screen.queryByText('board.drop')).toBeNull();
    });

    it('should add a new task there', async () => {
      const { daemon } = await open({}, { 'POST /api/projects/p1/tasks': task({ id: 't2' }) });
      fireEvent.click(screen.getAllByRole('button', { name: 'board.new.open' })[0]!);
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.change(dialog.getByLabelText('board.new.brief'), { target: { value: 'Some day' } });
      fireEvent.click(dialog.getByRole('button', { name: 'board.new.park' }));
      await settle();
      expect(daemon.changes().at(-1)!.body).toMatchObject({ title: 'Some day', backlog: true });
      expect(screen.getByText('board.new.parked')).toBeTruthy();
    });
  });

  describe('finished tasks', () => {
    const CLEAR = 'POST /api/projects/p1/tasks/clear';

    it('should leave the board all at once, or one at a time', async () => {
      const { daemon } = await open({ tasks: [task({ state: 'merged' })] }, { [CLEAR]: { count: 1 } });
      fireEvent.click(screen.getByRole('button', { name: 'board.clear_label' }));
      await settle();
      expect(screen.getByText('board.cleared')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'board.card.menu' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'board.card.clear' }));
      await settle();
      expect(daemon.changes()).toEqual([
        { call: CLEAR, body: { cleared: true } },
        { call: CLEAR, body: { cleared: true, taskIds: ['t1'] } },
      ]);
    });

    it('should be found again behind a button, and can come back', async () => {
      const { daemon } = await open({ tasks: [task({ state: 'merged', clearedAt: T0 })] }, { [CLEAR]: { count: 1 } });
      expect(screen.queryByRole('link', { name: 'Build the login form' })).toBeNull();
      // Nothing is left to clear.
      expect(screen.queryByRole('button', { name: 'board.clear_label' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'board.show_cleared' }));
      fireEvent.click(screen.getByRole('button', { name: 'board.card.menu' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'board.card.unclear' }));
      await settle();
      expect(daemon.changes()).toEqual([{ call: CLEAR, body: { cleared: false, taskIds: ['t1'] } }]);
    });
  });

  describe('the column for what waits for you', () => {
    const asked = (seq: number) => event(seq, 'question.created', { question: question() });
    const answered = (seq: number) => event(seq, 'question.answered', { question: question({ answer: 'Postgres', answeredAt: T0 }) });

    it('should be there only while a task waits, in the first place', async () => {
      const { daemon } = await open({ tasks: [task()] });
      const names = () => screen.getAllByRole('region').map(element => element.dataset.column);
      expect(names()).toEqual(['waiting', 'working', 'checking', 'done']);

      act(() => daemon.sendEvents(asked(11)));
      await settle();
      expect(names()).toEqual(['needs_you', 'waiting', 'working', 'checking', 'done']);
      expect(within(region('needs_you')).getByText('Which database?')).toBeTruthy();
      expect(within(region('waiting')).queryByRole('link')).toBeNull();

      act(() => daemon.sendEvents(answered(12)));
      await settle();
      expect(names()).toEqual(['waiting', 'working', 'checking', 'done']);
      expect(within(region('waiting')).getByRole('link')).toBeTruthy();
    });

    it('should keep the focus on the task when it goes', async () => {
      const { daemon } = await open({ tasks: [task()] });
      act(() => daemon.sendEvents(asked(11)));
      await settle();
      const link = () => screen.getByRole('link', { name: 'Build the login form' });
      act(() => link().focus());

      act(() => daemon.sendEvents(answered(12)));
      await settle();

      expect(region('waiting').contains(link())).toBe(true);
      expect(document.activeElement).toBe(link());
    });

    it('should leave the focus alone when it was no longer there', async () => {
      const { daemon } = await open({ tasks: [task()] });
      act(() => daemon.sendEvents(asked(11)));
      await settle();
      const link = screen.getByRole('link', { name: 'Build the login form' });
      act(() => link.focus());
      act(() => link.blur());

      act(() => daemon.sendEvents(answered(12)));
      await settle();

      expect(document.activeElement).toBe(document.body);
    });
  });

  it('should fold finished tasks after ten and keep cancelled ones apart', async () => {
    const done = Array.from({ length: 12 }, (_, index) => task({ id: `d${index}`, title: `Done ${index}`, state: 'merged', updatedAt: T0 + index }));
    await open({ tasks: [...done, task({ id: 'c', title: 'Dropped', state: 'cancelled' })] });
    const links = () => within(region('done')).getAllByRole('link');
    expect(links()).toHaveLength(10);
    expect(screen.queryByText('Dropped')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'board.show_all' }));
    expect(links()).toHaveLength(12);
    fireEvent.click(screen.getByRole('button', { name: 'board.show_cancelled' }));
    expect(screen.getByText('Dropped')).toBeTruthy();
  });

  it('should put a closed task with the finished ones, as closed', async () => {
    setViewport(390);
    await open({ tasks: [task({ id: 't0', title: 'Schema', state: 'closed' }), task({ title: 'Form', dependsOn: ['t0'] })] });

    const card = within(region('done')).getByRole('link', { name: 'Schema' }).closest('article')!;
    expect(card.textContent).toContain('board.line.closed');
    expect(card.textContent).not.toContain('board.line.merged');
    // A closed one holds nothing up.
    expect(screen.getByRole('link', { name: 'Form' }).closest('article')!.textContent).not.toContain('board.depends');

    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    expect(within(screen.getByRole('dialog')).queryByRole('checkbox', { name: 'Schema' })).toBeNull();
  });

  it('should not say that there are no tasks when all of them were closed', async () => {
    await open({ project: project({ name: 'Shop', progress: { merged: 0, total: 0 } }), tasks: [task({ state: 'closed' })] });

    expect(screen.queryByText('board.empty_title')).toBeNull();
    // Nothing is counted, so there is nothing to say under the title.
    expect(screen.getByRole('heading', { level: 1, name: 'board.title' }).parentElement!.textContent).toBe('board.title');
  });

  it('should say what to do when there are no tasks', async () => {
    const { router } = await open({ project: project({ progress: { merged: 0, total: 0 } }) });

    expect(screen.getByText('board.empty_title')).toBeTruthy();
    expect(screen.getByText('board.empty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'board.to_manager' }));
    await settle();
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('should tell a project that is gone from one that could not be loaded', async () => {
    await openApp('/projects/p1/board', { 'GET /api/projects/p1/snapshot': failWith('not_found') });
    expect(screen.getByText('board.not_found')).toBeTruthy();
  });

  it('should add a task by hand and keep the text when that fails', async () => {
    const { daemon } = await open({ tasks: [task(), task({ id: 't0', title: 'Schema', state: 'merged' })] }, { 'POST /api/projects/p1/tasks': failWith('internal') });
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    const dialog = within(screen.getByRole('dialog'));
    const create = dialog.getByRole<HTMLButtonElement>('button', { name: 'board.new.create' });
    const type = (label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });

    expect([...dialog.getByLabelText<HTMLSelectElement>('board.new.role').options].map(option => option.textContent)).toEqual(['Developer', 'Tester']);
    expect(create.disabled).toBe(true);
    expect(dialog.queryByLabelText('linked.place.label')).toBeNull();
    // A finished task holds nothing up, so it isn't offered.
    expect(dialog.queryByText('Schema')).toBeNull();
    type('board.new.name', 'Search field ');
    type('board.new.brief', 'Add it to the shop');
    type('board.new.acceptance', 'It finds tea');
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Build the login form' }));
    fireEvent.click(create);
    await settle();

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(dialog.getByLabelText<HTMLInputElement>('board.new.name').value).toBe('Search field ');

    daemon.answers['POST /api/projects/p1/tasks'] = task({ id: 't2' });
    fireEvent.click(create);
    await settle();

    expect(daemon.changes().at(-1)).toEqual({
      call: 'POST /api/projects/p1/tasks',
      body: { title: 'Search field', role: 'developer', brief: 'Add it to the shop', acceptance: 'It finds tea', dependsOn: ['t1'] },
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('board.new.created')).toBeTruthy();
  });

  it('should ask which computer a new task runs on, where the project has linked ones', async () => {
    const answers = { 'POST /api/projects/p1/tasks': task({ id: 't2' }), ...linked([machine({ id: 'm1', name: 'MacBook' })]) };
    const view = await open({ project: project({ helpers: [{ machineId: 'm1', sendIgnoredFiles: false }] }) }, answers);
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    const dialog = within(screen.getByRole('dialog'));
    const place = dialog.getByRole<HTMLSelectElement>('combobox', { name: 'linked.place.label' });
    expect([...place.options].map(({ text }) => text)).toEqual(['linked.place.project.auto', 'linked.this_computer', 'MacBook']);
    fireEvent.change(dialog.getByLabelText('board.new.brief'), { target: { value: 'On the Mac' } });
    fireEvent.change(place, { target: { value: 'm1' } });
    fireEvent.click(dialog.getByRole('button', { name: 'board.new.create' }));
    await settle();
    expect(view.daemon.changes().at(-1)!.body).toMatchObject({ runsOn: 'm1' });
  });

  it('should attach pictures to a new task', async () => {
    const { daemon } = await open({}, { 'POST /api/projects/p1/tasks': task({ id: 't2' }) });
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('board.new.brief'), { target: { value: 'Like the picture' } });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [pngFile(), pngFile()] } });
    await settle();
    fireEvent.click(dialog.getAllByRole('button', { name: 'common.pictures.remove' })[0]!);
    fireEvent.click(dialog.getByRole('button', { name: 'board.new.create' }));
    await settle();

    expect(daemon.changes().at(-1)!.body).toMatchObject({ brief: 'Like the picture', pictures: [expect.stringMatching(/^iVBORw0K/)] });
  });

  it('should offer a report to every role, and changes only to those that may write', async () => {
    const roleOf = (name: string, access: 'read' | 'write') => ({ projectId: 'p1', name, title: name, access, active: true, instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null }] });
    const found = task({ id: 't0', kind: 'report', title: 'Why it is slow', state: 'accepted' });
    const { daemon } = await open(
      { tasks: [found], roles: [roleOf('lead', 'read'), roleOf('analyst', 'read'), roleOf('developer', 'write')] },
      { 'POST /api/projects/p1/tasks': task({ id: 't2' }) },
    );
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    const dialog = within(screen.getByRole('dialog'));
    const pick = (label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    const roles = () => [...dialog.getByLabelText<HTMLSelectElement>('board.new.role').options].map(option => option.textContent);

    expect(roles()).toEqual(['developer']);
    pick('board.new.kind', 'report');
    expect(roles()).toEqual(['analyst', 'developer']);
    pick('board.new.role', 'analyst');
    expect(dialog.getByText('board.new.kind_report_hint')).toBeTruthy();
    for (const label of ['board.new.name', 'board.new.brief', 'board.new.acceptance']) pick(label, 'x');
    // One that is accepted already can still be passed on.
    fireEvent.click(dialog.getByRole('checkbox', { name: 'board.dependency_done' }));
    fireEvent.click(dialog.getByRole('button', { name: 'board.new.create' }));
    await settle();

    expect(daemon.changes().at(-1)!.body).toEqual({ title: 'x', brief: 'x', acceptance: 'x', role: 'analyst', kind: 'report', dependsOn: ['t0'] });
  });

  it('should say why nobody can take changes when no role may write', async () => {
    const readers = ['lead', 'analyst'].map(name => ({ projectId: 'p1', name, title: name, access: 'read' as const, active: true, instructions: '', bindings: [] }));
    await open({ tasks: [task()], roles: readers });
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    const dialog = within(screen.getByRole('dialog'));

    expect(dialog.getByLabelText<HTMLSelectElement>('board.new.kind').value).toBe('report');
    fireEvent.change(dialog.getByLabelText('board.new.kind'), { target: { value: 'change' } });
    expect(dialog.getByText('board.new.only_reports')).toBeTruthy();
  });

  it('should show an accepted report as done and never as merged', async () => {
    await open({ tasks: [task({ kind: 'report', state: 'accepted' })] });

    expect(screen.getByText('task.report')).toBeTruthy();
    expect(screen.getByText('board.line.accepted')).toBeTruthy();
    expect(screen.queryByText('board.line.merged')).toBeNull();
  });

  it('should need only what to do', async () => {
    const { daemon } = await open({}, { 'POST /api/projects/p1/tasks': task({ id: 't2' }) });
    fireEvent.click(screen.getAllByRole('button', { name: 'board.new.open' })[0]!);
    const dialog = within(screen.getByRole('dialog'));
    const brief = dialog.getByLabelText('board.new.brief');
    const create = dialog.getByRole<HTMLButtonElement>('button', { name: 'board.new.create' });
    expect(document.activeElement).toBe(brief);

    fireEvent.change(brief, { target: { value: ' \n ' } });
    expect(create.disabled).toBe(true);
    fireEvent.change(brief, { target: { value: 'Add a search field\nIt finds tea.\n' } });
    fireEvent.click(create);
    await settle();

    expect(daemon.changes().at(-1)!.body).toEqual({
      title: 'Add a search field',
      role: 'developer',
      brief: 'Add a search field\nIt finds tea.',
      acceptance: 'board.new.acceptance_none_change',
    });
  });

  it.each([
    ['the one that builds, before there are tasks', ['designer', 'developer', 'tester'], [], 'developer'],
    ['the one of the newest task', ['designer', 'developer', 'tester'], [task({ id: 't1', role: 'developer' }), task({ id: 't2', role: 'tester', createdAt: T0 + 1 })], 'tester'],
    ['another one when that role is gone', ['designer', 'developer'], [task({ id: 't1', role: 'designer' }), task({ id: 't2', role: 'tester', createdAt: T0 + 1 })], 'designer'],
    ['the only one there is', ['writer'], [], 'writer'],
  ])('should suggest a role: %s', async (_, names, tasks, expected) => {
    await open({ roles: [roles[0]!, ...names.map(name => role(name, name))], tasks });
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));

    expect(within(screen.getByRole('dialog')).getByLabelText<HTMLSelectElement>('board.new.role').value).toBe(expected);
  });

  it('should offer only roles that can do the task, also when the team changes', async () => {
    const reader = { ...role('reviewer', 'Reviewer'), access: 'read' as const };
    const { daemon } = await open({ roles: [roles[0]!, reader, role('designer', 'Designer'), role('developer', 'Developer')], tasks: [task({ role: 'reviewer' })] }, { 'POST /api/projects/p1/tasks': task({ id: 't2' }) });
    fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
    const dialog = within(screen.getByRole('dialog'));
    const select = dialog.getByLabelText<HTMLSelectElement>('board.new.role');
    expect([...select.options].map(option => option.value)).toEqual(['designer', 'developer']);
    expect(select.value).toBe('developer');

    act(() => daemon.sendEvents(event(11, 'roles.updated', { projectId: 'p1', roles: [roles[0]!, reader, role('designer', 'Designer')] })));
    await settle();
    fireEvent.change(dialog.getByLabelText('board.new.brief'), { target: { value: 'Fix the total' } });

    expect(select.value).toBe('designer');
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'board.new.create' }).disabled).toBe(false);
  });

  it('should open the form when another page asks for it, and only once', async () => {
    const { router } = await openApp('/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ roles }) });
    await act(() => router.navigate(paths.board('p1'), { state: NEW_TASK }));
    await settle();

    expect(router.state.location.pathname).toBe('/projects/p1/board');
    // Gone already while it is open: an answer that comes later has no page to change.
    expect(router.state.location.state).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'common.close' }));
    await settle();

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.state).toBeNull();
  });

  describe('the model of a new task', () => {
    const work = account({ models: [model('gpt-x', 'GPT X')] });
    const claude = account({ id: 'c1', alias: 'Claude Work', provider: 'claude', models: [model('opus', 'Opus 5')] });
    const staffed = [
      role('developer', 'Developer', [{ accountId: 'a1', rank: 0, model: 'auto' }]),
      role('tester', 'Tester', [{ accountId: 'a1', rank: 0, model: null }]),
      role('designer', 'Designer', [
        { accountId: 'c1', rank: 0, model: 'auto' },
        { accountId: 'a1', rank: 1, model: 'auto' },
      ]),
    ];
    const openForm = async (accounts = [work, claude], effort?: string) => {
      const roles = staffed.map(row => ({ ...row, bindings: row.bindings.map(binding => ({ ...binding, ...(effort && { effort }) })) }));
      const { daemon } = await open(
        {},
        {
          'GET /api/overview': overview({ accounts }),
          'GET /api/projects/p1/snapshot': snapshot({ roles }),
          'POST /api/projects/p1/tasks': task({ id: 't2' }),
        },
      );
      fireEvent.click(screen.getByRole('button', { name: 'board.new.open' }));
      const dialog = within(screen.getByRole('dialog'));
      const pick = (label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });
      const create = async () => {
        for (const label of ['board.new.name', 'board.new.brief', 'board.new.acceptance']) pick(label, 'x');
        fireEvent.click(dialog.getByRole('button', { name: 'board.new.create' }));
        await settle();
        return daemon.changes().at(-1)!.body as Record<string, unknown>;
      };
      const offered = () => {
        const button = dialog.queryByLabelText('board.new.model');
        return button ? modelsIn(button) : [];
      };
      return { pick, pickModel: (which: string | number) => pickModel(dialog.getByLabelText('board.new.model'), which), create, offered };
    };

    it('should send the chosen one', async () => {
      const form = await openForm();
      expect(form.offered()).toEqual(['board.new.model_usual', 'GPT X']);
      form.pickModel('GPT X');
      expect(await form.create()).toMatchObject({ role: 'developer', model: 'gpt-x' });
    });

    it('should send who reviews only when that differs from the project', async () => {
      const form = await openForm();
      expect(await form.create()).not.toHaveProperty('leadReviews');
      cleanup();
      const own = await openForm();
      fireEvent.click(screen.getByRole('switch', { name: 'task.review.manager' }));
      expect(await own.create()).toMatchObject({ leadReviews: false });
    });

    it('should send none when none is chosen', async () => {
      const form = await openForm();
      expect(await form.create()).not.toHaveProperty('model');
    });

    it('should offer the levels of a role on Auto effort, for the chosen model', async () => {
      const own = { ...work, models: [model('gpt-x', 'GPT X', { isDefault: true, efforts: levels('low', 'max') }), model('mini', 'Mini', { efforts: [] })] };
      const form = await openForm([own, claude], AUTO_EFFORT);
      const efforts = () => screen.queryByLabelText('board.new.effort');
      form.pick('board.new.effort', 'max');
      form.pickModel('Mini');
      expect(efforts()).toBeNull();
      form.pickModel('GPT X');
      expect(await form.create()).toMatchObject({ model: 'gpt-x', effort: 'max' });
      cleanup();
      await openForm([own, claude]);
      expect(efforts()).toBeNull();
    });

    it('should name the accounts when several are on Auto, and forget the choice with the role', async () => {
      const form = await openForm();
      form.pickModel('GPT X');
      form.pick('board.new.role', 'designer');
      expect(form.offered()).toEqual(['board.new.model_usual', 'board.new.model_of', 'board.new.model_of']);
      expect(await form.create()).not.toHaveProperty('model');
    });

    it('should say that another account may take the task, but only where there is one', async () => {
      const form = await openForm();
      form.pickModel('GPT X');
      expect(screen.queryByText('board.new.model_hint')).toBeNull();
      form.pick('board.new.role', 'designer');
      expect(screen.queryByText('board.new.model_hint')).toBeNull();
      form.pickModel(2);
      expect(screen.getByText('board.new.model_hint')).toBeTruthy();
    });

    it.each([{ enabled: false }, { status: 'signed_out' as const }])('should not offer what an account has that nothing starts on: %j', async o => {
      const form = await openForm([{ ...work, ...o }, claude]);
      expect(form.offered()).toEqual([]);
      form.pick('board.new.role', 'designer');
      expect(form.offered()).toEqual(['board.new.model_usual', 'Opus 5']);
    });

    it('should ask for none when no account is on Auto or none has a list', async () => {
      const form = await openForm();
      form.pick('board.new.role', 'tester');
      expect(form.offered()).toEqual([]);
    });

    it('should ask for none while the list is unknown', async () => {
      const form = await openForm([account()]);
      expect(form.offered()).toEqual([]);
    });
  });

  it('should have the other sections of the project under "More" on a phone', async () => {
    setViewport(375);
    const { router } = await open({ tasks: [task()] });
    const bar = within(screen.getByRole('navigation', { name: 'workspace.sections' }));
    expect(bar.getAllByRole('link').map(link => link.textContent)).toEqual(['sidebar.chat', 'board.nav', 'teamMap.nav']);
    expect(bar.getAllByRole('button').map(button => button.textContent)).toEqual(['workspace.projects', 'workspace.more']);

    fireEvent.click(bar.getByRole('button', { name: 'workspace.more' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'team.nav.memory' }));
    await settle();

    expect(router.state.location.pathname).toBe('/projects/p1/memory');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Needs you', () => {
  it('should bring proposed notes and stopped tasks together and open them', async () => {
    const stopped = task({ state: 'needs_owner', lastError: 'The tests fail' });
    const { router } = await open(
      { tasks: [stopped] },
      {
        'GET /api/overview': overview({ tasks: [stopped], accounts: [account()], holds: [hold()] }),
        'GET /api/notes': { notes: [note({ projectId: null, approved: false, text: 'Use tabs', author: { by: 'agent', role: 'developer', projectId: 'p1', taskId: 't1' } })] },
        'GET /api/tasks/t1': { task: stopped, brief: 'Do it', acceptance: 'Works', baseSha: null, submissionSummary: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [] },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'needs.open' }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByText('Use tabs')).toBeTruthy();
    expect(panel.getByRole('link', { name: 'needs.open_note' }).getAttribute('href')).toBe('/settings/notes');

    fireEvent.click(panel.getByRole('link', { name: 'needs.open_task_named' }));
    await settle();

    expect(router.state.location.search).toBe('?task=t1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(screen.getByRole('complementary', { name: 'workspace.panel' })).getByText('Do it')).toBeTruthy();
  });
});
