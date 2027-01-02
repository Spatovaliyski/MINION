import { MAX_PICTURES, type MessageView } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { event, message, session, snapshot, task, textItem } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';
import { pngFile } from '../../../../../testing/pictures';

const EDIT = 'PATCH /api/projects/p1/messages/m1';
const SEND = 'POST /api/projects/p1/messages';
const picture = (id: string) => ({ id, type: 'image/png' as const, bytes: 40 });
const waiting = (o: Partial<MessageView> = {}) => message({ sessionId: null, body: 'The old text', isEditable: true, ...o });
const running = session({ runningTurn: { id: 'turn1', startedAt: 1 } });

const setup = async (sent = waiting(), answers: Answers = {}, path = '/projects/p1') => {
  const app = await openApp(path, {
    'GET /api/projects/p1/snapshot': snapshot({ sessions: [running], queuedMessages: [sent] }),
    [EDIT]: ({ body }: { body: unknown }) => ({ ...sent, ...(body as object) }),
    [SEND]: message({ id: 'm2' }),
    'GET /api/pictures/one': () => Object.assign(new Response(), { blob: async () => pngFile() }), // Node's own blob is none that jsdom can read.
    ...answers,
  });
  const read = async () => {
    act(() => app.daemon.sendEvents(event(11, 'message.delivered', { messageIds: ['m1'], turnId: 'turn1' }, { sessionId: 's1' })));
    await settle();
  };
  const changes = () => app.daemon.changes().map(({ call, body }) => [call, body]);
  return { ...app, read, changes };
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const open = () => fireEvent.click(button('session.edit.label'));
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'session.edit.label' });
const editor = () => screen.queryByRole('form', { name: 'session.edit.label' });
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
const type = (text: string, into = field()) => fireEvent.change(into, { target: { value: text } });
const press = async (name: string) => {
  fireEvent.click(button(name));
  await settle();
};

beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MessageEditor', () => {
  it('should save the changed text and pictures, and leave the message box alone', async () => {
    const { changes } = await setup(waiting({ pictures: [picture('one'), picture('two')] }));
    type('Something else', box());
    open();
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('The old text');

    type('The new text');
    fireEvent.click(within(editor()!).getAllByRole('button', { name: 'common.pictures.remove' })[0]!);
    fireEvent.paste(field(), { clipboardData: { files: [pngFile()], getData: () => '' } });
    await settle();
    await press('session.edit.save');

    expect(changes()).toEqual([[EDIT, { body: 'The new text', keepPictures: ['two'], pictures: [expect.stringMatching(/^iVBOR/)] }]]);
    expect(editor()).toBeNull();
    expect(box().value).toBe('Something else');
    expect(document.activeElement).toBe(button('session.edit.label'));
  });

  it('should change nothing on Cancel and Escape, and start from the message again', async () => {
    const { changes } = await setup();
    for (const leave of [() => fireEvent.click(button('session.edit.cancel')), () => fireEvent.keyDown(field(), { key: 'Escape' })]) {
      open();
      type('Changed my mind');
      leave();
      expect(editor()).toBeNull();
      expect(screen.getByText('The old text')).toBeTruthy();
      expect(document.activeElement).toBe(button('session.edit.label'));
    }
    open();
    expect(field().value).toBe('The old text');
    // Not while an input method is at work.
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });
    expect(editor()).not.toBeNull();
    expect(changes()).toEqual([]);
  });

  it('should save with Enter, but send nothing that is empty or unchanged', async () => {
    const { changes } = await setup();
    open();
    type('  ');
    expect(button('session.edit.save').disabled).toBe(true);
    fireEvent.keyDown(field(), { key: 'Enter' });
    type('The old text');
    fireEvent.keyDown(field(), { key: 'Enter' });
    await settle();
    expect(editor()).toBeNull();
    expect(changes()).toEqual([]);

    open();
    type('The new text');
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    expect(changes()).toEqual([]);
    fireEvent.keyDown(field(), { key: 'Enter' });
    await settle();
    expect(changes()).toEqual([[EDIT, { body: 'The new text', keepPictures: [] }]]);
  });

  it('should count the pictures it has already to the limit', async () => {
    await setup(waiting({ pictures: Array.from({ length: MAX_PICTURES }, (_, index) => picture(`p${index}`)) }));
    open();
    fireEvent.paste(field(), { clipboardData: { files: [pngFile()], getData: () => '' } });
    await settle();
    expect(screen.getByText('common.pictures.left_out')).toBeTruthy();
    expect(within(editor()!).getAllByRole('img')).toHaveLength(MAX_PICTURES);
  });

  it('should keep what was typed when the agent was faster, and send it as a new message', async () => {
    const { changes } = await setup(waiting({ pictures: [picture('one')] }), { [EDIT]: failWith('expired') });
    open();
    type('The new text');
    await press('session.edit.save');

    expect(screen.getByText('session.edit.taken')).toBeTruthy();
    expect(field().value).toBe('The new text');
    // It can't be thrown away by a key.
    fireEvent.keyDown(field(), { key: 'Escape' });
    await press('session.edit.send_new');

    expect(changes().at(-1)).toEqual([SEND, expect.objectContaining({ to: 'lead', body: 'The new text', mode: 'queue', pictures: [expect.stringMatching(/^iVBOR/)] })]);
    expect(editor()).toBeNull();
  });

  it('should keep the sheets of a video together, and send the same video as a new message', async () => {
    const sheet = (id: string, moments: number[]) => ({ ...picture(id), video: { id: 'v', durationMs: 9_000, moments } });
    const answer = () => Object.assign(new Response(), { blob: async () => pngFile() });
    const { changes } = await setup(waiting({ pictures: [sheet('s1', [0, 500]), sheet('s2', [4_000])] }), { [EDIT]: failWith('expired'), 'GET /api/pictures/s1': answer, 'GET /api/pictures/s2': answer });
    open();
    expect(within(editor()!).getAllByRole('img')).toHaveLength(1);
    type('The new text');
    await press('session.edit.save');
    expect(changes().at(-1)).toEqual([EDIT, { body: 'The new text', keepPictures: ['s1', 's2'] }]);

    await press('session.edit.send_new');
    const sent = changes().at(-1)![1] as { video?: { id: string; sheets: { moments: number[] }[] }; pictures?: unknown };
    expect(sent.video).toMatchObject({ id: 'v', durationMs: 9_000, sheets: [{ moments: [0, 500] }, { moments: [4_000] }] });
    expect(sent.pictures).toBeUndefined();
  });

  it('should say at once that the agent has read it, and offer the message box only while that is empty', async () => {
    const { read, changes } = await setup();
    open();
    type('The new text');
    await read();
    expect(screen.getByText('session.edit.taken')).toBeTruthy();
    expect(field().value).toBe('The new text');

    type('Something else', box());
    expect(screen.queryByRole('button', { name: 'session.edit.to_box' })).toBeNull();
    type('', box());
    await press('session.edit.to_box');
    expect(box().value).toBe('The new text');
    expect(editor()).toBeNull();
    expect(changes()).toEqual([]);
  });

  it('should close when it is read with nothing changed, and offer no edit from then on', async () => {
    const { read } = await setup();
    open();
    await read();
    expect(editor()).toBeNull();
    expect(screen.queryByRole('button', { name: 'session.edit.label' })).toBeNull();
  });

  it('should keep the edit after another failure', async () => {
    await setup(waiting(), { [EDIT]: failWith('internal') });
    open();
    type('The new text');
    await press('session.edit.save');
    expect(field().value).toBe('The new text');
    expect(button('session.edit.save').disabled).toBe(false);
  });

  it('should keep the edit when the first session of the chat begins', async () => {
    const { daemon } = await setup(waiting(), { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [], leadSessionId: null, queuedMessages: [waiting()] }) });
    open();
    type('The new text');
    act(() => daemon.sendEvents(event(11, 'session.created', { session: session() })));
    await settle();
    expect(field().value).toBe('The new text');
  });

  it('should stay in view while the agent writes, and follow again afterwards', async () => {
    const items = Array.from({ length: 30 }, (_, index) => textItem(index + 1));
    const { daemon } = await setup(waiting(), {
      'GET /api/projects/p1/snapshot': snapshot({ sessions: [running] }),
      'GET /api/sessions/s1/timeline': { items: [...items, { kind: 'message', seq: 31, at: 1, message: waiting({ sessionId: 's1' }) }], nextBefore: null, seq: 10 },
    });
    const write = async (from: number) => {
      act(() => daemon.sendEvents(...Array.from({ length: 30 }, (_, index) => event(from + index, 'turn.text', { turnId: 'turn1', block: `n${from + index}`, text: `new ${from + index}`, final: true }))));
      await settle(200);
    };
    open();
    type('The new text');
    await write(11);
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: 'session.new_messages' })).toBeNull();

    await press('session.edit.cancel');
    await press('session.new_messages');
    await write(41);
    expect(screen.getByText('new 70')).toBeTruthy();
  });

  it.each([
    ['a role', 'role:frontend', '/projects/p1/roles/frontend', {}],
    ['a worker', 'task:t1', '/projects/p1/sessions/s2', { taskId: 't1' }],
  ] as const)('should be there in the chat with %s', async (_who, recipient, path, more) => {
    const sent = waiting({ recipient, ...more });
    const sessions = [session(), session({ id: 's2', role: 'frontend', taskId: 't1' })];
    const role = { projectId: 'p1', name: 'frontend', title: 'Frontend', access: 'read' as const, instructions: '', bindings: [], reportsTo: 'lead' as const, contacts: [], active: true };
    const { changes } = await setup(sent, {
      'GET /api/projects/p1/snapshot': snapshot({ sessions, roles: [role], tasks: [task({ state: 'running', sessionId: 's2' })], queuedMessages: [sent] }),
      'GET /api/sessions/s2/timeline': { items: [], nextBefore: null, seq: 10 },
    }, path);
    open();
    type('The new text');
    await press('session.edit.save');
    expect(changes()).toEqual([[EDIT, { body: 'The new text', keepPictures: [] }]]);
  });

  it('should not be there for a message that may have been read', async () => {
    await setup(waiting({ isEditable: false }));
    expect(screen.getByText(/^session.receipt.waiting/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'session.edit.label' })).toBeNull();
  });
});
