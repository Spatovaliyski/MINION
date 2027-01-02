import { AUTONOMY } from '@orc/contracts';
import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { event, message, project, session, snapshot, task } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';
import { pngFile } from '../../../../../testing/pictures';

const SEND = 'POST /api/projects/p1/messages';
const running = { sessions: [session({ runningTurn: { id: 'turn1', startedAt: 1 } })] };

const setup = async (answers: Answers = {}) => {
  const app = await openApp('/projects/p1', { [SEND]: message(), ...answers });
  const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
  const type = (value: string) => fireEvent.change(input(), { target: { value } });
  const bodies = () => app.daemon.changes().map(({ body }) => body as { idempotencyKey: string; body: string; mode: string; to: string });
  return { ...app, input, type, bodies };
};
const sendButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'composer.send' });

beforeEach(installLayout);
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Composer', () => {
  it('should send a message to the lead and clear the text, without a choice while nothing runs', async () => {
    const { type, input, bodies } = await setup();
    expect(sendButton().disabled).toBe(true);
    expect(screen.queryByRole('radio', { name: 'composer.interrupt' })).toBeNull();

    type('Build a login page');
    fireEvent.click(sendButton());
    await settle();

    expect(bodies()).toMatchObject([{ to: 'lead', body: 'Build a login page', mode: 'now' }]);
    expect(input().value).toBe('');
  });

  it('should say that nothing is running, which is no warning', async () => {
    await setup({ 'GET /api/projects/p1/snapshot': snapshot({ tasks: [task({ state: 'merged' })] }) });

    expect(screen.getByText('composer.hint.idle_lead').closest('p')!.className).not.toContain('warn');
  });

  it('should leave a message for after the turn when that is chosen', async () => {
    const { type, bodies } = await setup({ 'GET /api/projects/p1/snapshot': snapshot(running) });
    fireEvent.click(screen.getByRole('radio', { name: 'composer.queue' }));
    expect(screen.getByText('composer.hint.queue_lead')).toBeTruthy();
    type('Later');
    fireEvent.click(sendButton());
    await settle();
    expect(bodies()).toMatchObject([{ mode: 'queue' }]);
  });

  it('should interrupt once and then go back to telling the agent at work', async () => {
    const { type, bodies } = await setup({ 'GET /api/projects/p1/snapshot': snapshot(running) });
    expect(screen.getByText('composer.hint.now_lead').closest('p')!.className).not.toContain('warn');
    // Not inside the box that is typed in.
    expect(screen.getByText('composer.hint.now_lead').closest('form')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'composer.interrupt' }));
    expect(screen.getByText('composer.hint.interrupt')).toBeTruthy();
    type('Stop, use Postgres');
    fireEvent.click(sendButton());
    await settle();

    expect(bodies()).toMatchObject([{ mode: 'interrupt' }]);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'composer.now' }).checked).toBe(true);
  });

  it('should send with Enter, but not with Shift+Enter or while composing a word', async () => {
    const { type, input, bodies } = await setup();
    type('Hello');

    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    await settle();
    expect(bodies()).toHaveLength(0);
    fireEvent.keyDown(input(), { key: 'Enter' });
    await settle();
    expect(bodies()).toHaveLength(1);
  });

  it('should repeat a failed message under the same key, and a changed one under a new key', async () => {
    const { daemon, type, input, bodies } = await setup({ [SEND]: () => new Response('', { status: 502 }) });
    type('Hello');

    fireEvent.click(sendButton());
    await settle();
    expect(input().value).toBe('Hello');
    fireEvent.click(sendButton());
    await settle();
    daemon.answers[SEND] = message();
    type('Hello there');
    fireEvent.click(sendButton());
    await settle();

    const [first, second, third] = bodies().map(({ idempotencyKey }) => idempotencyKey);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(first!.length).toBeGreaterThanOrEqual(8);
  });

  it('should keep what was typed while the message was on its way', async () => {
    let arrive!: (value: unknown) => void;
    const { type, input } = await setup({ [SEND]: () => new Promise(done => (arrive = done)) });
    type('First');
    fireEvent.click(sendButton());
    await settle();

    type('First and more');
    arrive(message());
    await settle();

    expect(input().value).toBe('First and more');
  });

  it('should not promise a start while the lead has to wait', async () => {
    await setup({ 'GET /api/projects/p1/snapshot': snapshot({ project: project({ leadPausedReason: 'Failed 3 times' }) }) });

    expect(screen.getByText('composer.hint.waiting')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'session.resume' })).toBeTruthy();
  });

  it('should keep the text while offline', async () => {
    const { daemon, type, input } = await setup();
    type('Hello');

    act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));

    expect(sendButton().disabled).toBe(true);
    expect(input().value).toBe('Hello');
    expect(screen.getByText('composer.offline')).toBeTruthy();
  });

  it('should stop a running turn, and offer that only while one runs', async () => {
    const { daemon } = await setup({ 'POST /api/sessions/s1/interrupt': { interrupted: true } });
    expect(screen.queryByRole('button', { name: 'composer.stop' })).toBeNull();

    act(() => daemon.sendEvents(event(11, 'turn.started', { turnId: 'turn1', sessionId: 's1', taskId: null, accountId: 'a1', messageIds: [] })));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'composer.stop' }));
    await settle();

    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/sessions/s1/interrupt' }]);
  });

  it('should focus for a new goal', async () => {
    const { input } = await setup();

    fireEvent.click(screen.getByRole('link', { name: 'sidebar.new_goal' }));
    await settle();

    expect(document.activeElement).toBe(input());
  });

  it('should send pictures, also without a text, and forget them once sent', async () => {
    const { daemon, bodies } = await setup({ [SEND]: () => new Response('', { status: 502 }) });
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(picker, { target: { files: [pngFile()] } });
    await screen.findByRole('img', { name: 'common.pictures.nth' });
    expect(sendButton().disabled).toBe(false);

    fireEvent.click(sendButton());
    await settle();
    daemon.answers[SEND] = message();
    fireEvent.click(sendButton());
    await settle();

    const [first, second] = bodies() as unknown as { idempotencyKey: string; pictures: string[] }[];
    expect(second).toMatchObject({ body: '', pictures: [expect.stringMatching(/^iVBORw0K/)] });
    // The same pictures under the same key, so they can't arrive twice.
    expect(second!.idempotencyKey).toBe(first!.idempotencyKey);
    expect(screen.queryByRole('img', { name: 'common.pictures.nth' })).toBeNull();
    expect(sendButton().disabled).toBe(true);
  });

  it('should show that pictures are on their way, and not offer to take them off', async () => {
    await setup({ [SEND]: () => new Promise(() => {}) });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [pngFile()] } });
    await screen.findByRole('button', { name: 'common.pictures.remove' });

    fireEvent.click(sendButton());
    await settle();

    expect(screen.getByText('composer.sending')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.pictures.remove' })).toBeNull();
  });

  it('should tell the user when sending is refused', async () => {
    const { type, input } = await setup({ [SEND]: failWith('conflict') });
    type('Hello');

    fireEvent.click(sendButton());
    await settle();

    expect(screen.getByText('errors.specific.conflict')).toBeTruthy();
    expect(input().value).toBe('Hello');
  });
});

describe('what surrounds the composer', () => {
  it.each([
    [{}, 'ask', 'manual'],
    [AUTONOMY.lead, 'lead', 'decides'],
    [AUTONOMY.own, 'own', 'own'],
    [{ mergePolicy: 'lead', approvalMode: 'auto' }, 'custom', 'lead'],
    [{ mergePolicy: 'auto', approvalMode: 'full' }, 'custom', 'auto'],
    [{ ...AUTONOMY.own, config: { found: false, gates: [], hash: null, error: null } }, 'own', 'no_gates'],
  ] as const)('should always say who may do what (%#)', async (change, level, merging) => {
    await setup({ 'GET /api/projects/p1/snapshot': snapshot({ project: project(change as Parameters<typeof project>[0]) }) });
    expect(screen.getByRole('button', { name: /^approvals.autonomy.current/ }).textContent).toBe(`approvals.autonomy.${level}.name`);
    expect(screen.getByText(`composer.policy.${merging}.`)).toBeTruthy();
  });

  it('should write to the task of a worker', async () => {
    const worker = session({ id: 's2', taskId: 't1', role: 'frontend' });
    const app = await openApp('/projects/p1/sessions/s2', {
      [SEND]: message(),
      'GET /api/projects/p1/snapshot': snapshot({ sessions: [session(), worker], tasks: [task()] }),
      'GET /api/sessions/s2/timeline': { items: [], nextBefore: null, seq: 10 },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'composer.label' }), { target: { value: 'Hi' } });
    fireEvent.click(sendButton());
    await settle();

    expect(app.daemon.changes()).toMatchObject([{ body: { to: 'task:t1' } }]);
  });

  it.each([
    ['review', 'review', false],
    ['merging', 'merging', true],
    ['verifying', 'idle_worker', false],
  ] as const)('should say what a message does to a task in %s', async (state, hint, isRefused) => {
    await openApp('/projects/p1/sessions/s2', {
      'GET /api/projects/p1/snapshot': snapshot({ sessions: [session(), session({ id: 's2', taskId: 't1', role: 'frontend' })], tasks: [task({ state })] }),
      'GET /api/sessions/s2/timeline': { items: [], nextBefore: null, seq: 10 },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'composer.label' }), { target: { value: 'Hi' } });

    expect(screen.getByText(`composer.hint.${hint}`)).toBeTruthy();
    expect(sendButton().disabled).toBe(isRefused);
  });

  it('should not offer to write to an archived session', async () => {
    await openApp('/projects/p1/sessions/old', { 'GET /api/sessions/old/timeline': { items: [], nextBefore: null, seq: 10 } });

    expect(screen.getByText('composer.ended')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'composer.label' })).toBeNull();
  });
});
