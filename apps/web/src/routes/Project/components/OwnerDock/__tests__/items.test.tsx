import type { ApprovalView, ProjectSnapshot } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import type { Answers } from '../../../../../testing/daemon';
import { installDialog } from '../../../../../testing/dialog';
import { approval, event, message, overview, push, question, session, snapshot, T0, task, textItem } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';

const SHA = 'a'.repeat(40);
/** Longer than the dock ignores presses after its card has changed. */
const SETTLED_MS = 650;

const worker = session({ id: 's2', taskId: 't1', role: 'frontend', runningTurn: { id: 'turn2', startedAt: T0 } });
const command = approval({ turnId: 'turn2', taskId: 't1', title: 'Run the tests' });
const merge = (id = 'm1', o: Partial<ApprovalView> = {}) =>
  approval({ id, turnId: null, taskId: 't2', title: `Merge ${id}`, detail: { kind: 'merge', headSha: SHA, recommendation: null }, ...o });
const pushing = () => {
  const { list, headSha, remote } = push();
  return approval({ id: 'p1', turnId: null, title: 'Push main', detail: { kind: 'push', headSha: headSha!, remote: remote!, why: 'manager', reason: null, ...list } });
};
const tasks = [task({ state: 'running', sessionId: 's2' }), task({ id: 't2', title: 'Prices', state: 'merging', headSha: SHA })];
const later = Array.from({ length: 10 }, (_, index) => textItem(index + 1));

const setup = async (o: Partial<ProjectSnapshot>, { path = '/projects/p1', ...answers }: Answers & { path?: string } = {}) => {
  const all = { tasks, sessions: [session(), worker], ...o };
  const { tasks: listed, sessions, approvals = [], questions = [] } = all;
  const timeline = { items: later, nextBefore: null, seq: 10 };
  const app = await openApp(path, {
    'GET /api/overview': overview({ tasks: listed, sessions, approvals, questions }),
    'GET /api/projects/p1/snapshot': snapshot(all),
    'GET /api/sessions/s1/timeline': timeline,
    'GET /api/sessions/s2/timeline': timeline,
    'GET /api/tasks/t2/diff': { baseSha: 'b'.repeat(40), headSha: SHA, files: [], patch: '', nextCursor: null, flags: [] },
    'POST /api/approvals/ap1': { ok: true },
    'POST /api/approvals/m1': { ok: true },
    'POST /api/approvals/m2': { ok: true },
    'POST /api/projects/p1/messages': message(),
    ...answers,
  });
  let seq = 11;
  const send = async (...[type, payload]: Parameters<typeof event> extends [number, ...infer Rest] ? Rest : never) => {
    act(() => app.daemon.sendEvents(event(seq++, type, payload)));
    await settle();
  };
  return { ...app, send, created: (row: ApprovalView) => send('approval.created', { approval: row }), resolved: (approvalId: string) => send('approval.resolved', { approvalId, status: 'allowed' }) };
};

const conversation = () => within(screen.getByRole('region', { name: 'session.messages' }));
const card = (name: string) => screen.getByRole('group', { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });

beforeEach(() => {
  installLayout();
  installDialog();
});
afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OwnerDock', () => {
  it.each([
    ['a merge', { approvals: [merge()] }, 'Merge m1', 'needs.approve_merge'],
    ['a request to push', { approvals: [pushing()] }, 'Push main', 'push.confirm'],
    ['a command of a worker', { approvals: [command] }, 'Run the tests', 'needs.allow'],
    ['a question', { questions: [question({ taskIds: [] })] }, 'needs.question_for_you', 'Postgres'],
  ])('should have %s outside the conversation, however much was written since', async (_, open, name, answer) => {
    await setup(open);

    expect(within(card(name)).getByRole('button', { name: answer })).toBeTruthy();
    expect(conversation().queryByRole('group')).toBeNull();
  });

  it('should lead to a task that stopped, and to a result that the owner reads', async () => {
    await setup({
      tasks: [
        task({ title: 'Stopped', state: 'needs_owner', lastError: 'Out of attempts', updatedAt: 1 }),
        task({ id: 't2', title: 'A report', kind: 'report', state: 'review', reportsToOwner: true, updatedAt: 2 }),
      ],
    });

    expect(within(card('Stopped')).getByText('Out of attempts')).toBeTruthy();
    expect(within(card('Stopped')).getByRole('link').getAttribute('href')).toBe('/projects/p1?task=t1');
    fireEvent.click(button('needs.next'));
    expect(within(card('A report')).getByText('board.line.accept')).toBeTruthy();
    expect(within(card('A report')).getByRole('link').getAttribute('href')).toBe('/projects/p1?task=t2');
  });

  it('should say who asks', async () => {
    await setup({ approvals: [command] });
    expect(within(card('Run the tests')).getByText('needs.asked_by')).toBeTruthy();
  });

  it('should keep the card in view when something more urgent comes in, and show that one next', async () => {
    const { created, resolved } = await setup({ approvals: [merge('m1'), merge('m2', { createdAt: T0 + 1 })] });
    await created(command);

    expect(card('Merge m1')).toBeTruthy();
    expect(screen.getByText('needs.place')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Run the tests' })).toBeNull();

    await resolved('m1');
    expect(card('Run the tests')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Merge m1' })).toBeNull();
  });

  it('should decide exactly what is shown', async () => {
    const { daemon } = await setup({ approvals: [merge('m1'), merge('m2', { createdAt: T0 + 1 })] });
    fireEvent.click(button('needs.next'));
    fireEvent.click(within(card('Merge m2')).getByRole('button', { name: 'needs.approve_merge' }));
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'POST /api/approvals/m2', body: { decision: 'allow', headSha: SHA } }]);
  });

  it.each([
    ['decided elsewhere', async ({ resolved }: Awaited<ReturnType<typeof setup>>) => resolved('m1')],
    [
      'replaced by one for a new commit',
      async ({ created, resolved }: Awaited<ReturnType<typeof setup>>) => {
        await resolved('m1');
        await created(merge('m2', { createdAt: T0 + 1 }));
      },
    ],
  ])('should ignore a press that was meant for a card that was just %s', async (_, change) => {
    const app = await setup({ approvals: [merge('m1'), merge('m2', { createdAt: T0 + 1 })] });
    await change(app);

    fireEvent.click(within(card('Merge m2')).getByRole('button', { name: 'needs.approve_merge' }));
    fireEvent.keyDown(card('Merge m2'), { key: 'Enter' });
    await settle();
    expect(app.daemon.changes()).toEqual([]);

    await settle(SETTLED_MS);
    fireEvent.click(within(card('Merge m2')).getByRole('button', { name: 'needs.approve_merge' }));
    await settle();
    expect(app.daemon.changes()).toHaveLength(1);
  });

  it('should not answer a question with keys that were meant for the one before it', async () => {
    const options = [{ label: 'Yes', recommended: true }];
    const first = question({ taskIds: [], options });
    const { daemon, send } = await setup({ questions: [first, question({ id: 'q2', taskIds: [], options, createdAt: T0 + 1 })] });
    await send('question.answered', { question: { ...first, answer: 'Yes', answeredAt: T0 } });

    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(card('needs.question_for_you'), { key: 'Enter', ctrlKey: true });
    await settle();
    expect(daemon.changes()).toEqual([]);
  });

  it('should push with a merge from its window', async () => {
    const { daemon } = await setup({ approvals: [merge()] }, { 'GET /api/projects/p1/push': push() });
    fireEvent.click(button('push.approve'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'push.approve' }));
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'POST /api/approvals/m1', body: { decision: 'allow', headSha: SHA, push: { headSha: push().headSha, fromSha: push().list.fromSha, remote: push().remote } } }]);
  });

  it('should show again what was put away when something new comes, and leave the focus and the text alone', async () => {
    const { created } = await setup({ approvals: [merge()] });
    fireEvent.click(button('needs.put_away'));
    expect(screen.queryByRole('group', { name: 'Merge m1' })).toBeNull();
    expect(button('needs.waiting needs.show')).toBeTruthy();

    input().focus();
    fireEvent.change(input(), { target: { value: 'Half a sen' } });
    await created(command);

    expect(card('Run the tests')).toBeTruthy();
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe('Half a sen');
  });

  it('should show a task again that stops a second time', async () => {
    const stopped = task({ title: 'Stopped', state: 'needs_owner' });
    const { send } = await setup({ tasks: [stopped] });
    fireEvent.click(button('needs.put_away'));
    await send('task.updated', { task: { ...stopped, state: 'ready' } });
    await send('task.updated', { task: stopped });

    expect(card('Stopped')).toBeTruthy();
  });

  it('should never decide with Enter in the message box', async () => {
    const { daemon } = await setup({ approvals: [command] });
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true });
    fireEvent.change(input(), { target: { value: 'Go on' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    await settle();

    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/projects/p1/messages']);
  });

  it('should take the focus along to the next card, and to the message box after the last', async () => {
    const { resolved } = await setup({ approvals: [merge('m1'), merge('m2', { createdAt: T0 + 1 })] });
    button('needs.approve_merge').focus();
    await resolved('m1');
    expect(document.activeElement).toBe(card('Merge m2'));
    await resolved('m2');
    expect(document.activeElement).toBe(input());
  });

  it("should have a worker's own command in its chat and nothing of other tasks, with a line in the transcript until it is decided", async () => {
    const other = approval({ id: 'ap2', turnId: 'turn3', taskId: 't2', title: 'Of another task' });
    const { resolved } = await setup(
      { approvals: [merge(), other, command], questions: [question()] },
      { path: '/projects/p1/sessions/s2', 'GET /api/sessions/s2/timeline': { items: [{ kind: 'approval', seq: 1, at: T0, approval: command }, ...later.slice(1, 3)], nextBefore: null, seq: 10 } },
    );

    expect(card('Run the tests')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'needs.next' })).toBeNull();
    expect(conversation().queryByRole('group')).toBeNull();
    fireEvent.click(conversation().getByRole('button', { name: 'needs.show_item' }));
    expect(document.activeElement).toBe(card('Run the tests'));

    await resolved('ap1');
    expect(screen.queryByRole('group', { name: 'Run the tests' })).toBeNull();
    expect(conversation().getByText('needs.decided.allowed')).toBeTruthy();
  });
});
