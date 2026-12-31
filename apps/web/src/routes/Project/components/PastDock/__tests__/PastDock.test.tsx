import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { event, message, overview, role, session, snapshot, T0, task } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';

beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const past = session({ id: 's0', title: 'The door', endedAt: T0 });
const present = session({ title: 'The window' });
const CAN = 'GET /api/projects/p1/sessions/s0/continuation';
const SEND = 'POST /api/projects/p1/messages';
const ROLES = [role(), role({ name: 'backend', title: 'Backend', access: 'write' }), role({ name: 'frontend', title: 'Frontend', access: 'write' })];
const fine = { problem: null, canSummarize: true, isBusy: false };

const setup = (continuation: unknown, answers: Answers = {}, sessions = [present, past], tasks = [task({ state: 'merged', mergeSha: 'a'.repeat(40) })]) =>
  openApp('/projects/p1/sessions/s0', {
    'GET /api/overview': overview({ sessions: sessions.filter(({ endedAt }) => endedAt === null) }),
    'GET /api/projects/p1/snapshot': snapshot({ sessions, tasks, roles: ROLES, leadSessionId: sessions.find(({ endedAt }) => endedAt === null)?.id ?? null }),
    'GET /api/projects/p1/sessions': { sessions: [] },
    'GET /api/sessions/s0/timeline': { items: [], nextBefore: null, seq: 10 },
    [CAN]: continuation,
    [SEND]: message({ sessionId: 's0' }),
    ...answers,
  });
const box = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
const write = async (text: string) => {
  fireEvent.change(box()!, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'composer.send' }));
  await settle();
};

describe('an ended chat', () => {
  it('should say what sending does before it goes on, and then show the chat of the role', async () => {
    const { daemon, router } = await setup(fine);
    expect(screen.getByText('composer.past.same composer.past.moves')).toBeTruthy();

    await write('And its colour?');

    expect(daemon.changes()).toMatchObject([{ call: SEND, body: { to: 'lead', body: 'And its colour?', goOn: { sessionId: 's0', as: 'same' } } }]);
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('should not mention another chat when there is none', async () => {
    await setup(fine, {}, [past]);

    expect(screen.getByText('composer.past.same')).toBeTruthy();
  });

  it('should send nothing while the role works in another chat, until that turn has ended', async () => {
    const working = session({ title: 'The window', runningTurn: { id: 'turn1', startedAt: T0 } });
    const { daemon } = await setup({ ...fine, isBusy: true }, {}, [working, past]);
    expect(screen.getByText('composer.past.busy')).toBeTruthy();
    await write('Hello');
    expect(daemon.changes()).toEqual([]);

    daemon.answers[CAN] = fine;
    act(() => daemon.sendEvents(event(11, 'turn.ended', { turnId: 'turn1', sessionId: 's1', outcome: 'ok' })));
    await settle();
    expect(screen.getByText('composer.past.same composer.past.moves')).toBeTruthy();
    // What was typed is still there.
    expect(box()!.value).toBe('Hello');
  });

  it('should say why it can not go on, and start a new one with its summary only when asked', async () => {
    const { daemon } = await setup({ ...fine, problem: 'lost' });
    expect(screen.getByText('composer.past.problem.lost')).toBeTruthy();
    expect(box()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'composer.past.start_summary' }));
    expect(screen.getByText('composer.past.summary composer.past.moves')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    await write('Again');

    expect(daemon.changes()).toMatchObject([{ body: { goOn: { sessionId: 's0', as: 'summary' } } }]);
  });

  it('should offer nothing where even a summary would reach nobody', async () => {
    await setup({ problem: 'role_gone', canSummarize: false, isBusy: false });

    expect(screen.getByText('composer.past.problem.role_gone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'composer.past.start_summary' })).toBeNull();
  });

  it('should keep the text and look again when the daemon refuses', async () => {
    const { daemon, router } = await setup(fine, { [SEND]: failWith('conflict') });
    daemon.answers[CAN] = { ...fine, problem: 'signed_out' };

    await write('Hello');

    expect(screen.getByText('composer.past.refused')).toBeTruthy();
    expect(screen.getByText('composer.past.problem.signed_out')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/projects/p1/sessions/s0');
  });
});

describe('an ended session of a task', () => {
  const ofTask = session({ id: 's0', taskId: 't1', role: 'frontend', endedAt: T0 });

  it('should offer a follow-up task with the role and the old task filled in, and create nothing', async () => {
    const { daemon, router } = await setup(undefined, {}, [ofTask]);
    expect(box()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'composer.past.follow_up' }));
    await settle();

    expect(router.state.location.pathname).toBe('/projects/p1/board');
    expect(screen.getByLabelText<HTMLTextAreaElement>('board.new.brief').value).toBe('composer.past.follow_up_brief_merged');
    expect(screen.getByLabelText<HTMLSelectElement>('board.new.role').value).toBe('frontend');
    expect(daemon.changes()).toEqual([]);
  });

  it('should write to the task while that goes on', async () => {
    const { daemon } = await setup(undefined, {}, [ofTask], [task({ state: 'review' })]);
    expect(screen.getByText('composer.past.task_open')).toBeTruthy();

    await write('Make it blue');

    expect(daemon.changes()).toMatchObject([{ call: SEND, body: { to: 'task:t1' } }]);
    expect(daemon.changes()[0]!.body).not.toHaveProperty('goOn');
  });
});
