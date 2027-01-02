import type { QuestionView } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith } from '../../../../../testing/daemon';
import { event, message, overview, question, snapshot, T0, task } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';

const first = question({ taskIds: [], options: [{ label: 'SQLite', recommended: true }, { label: 'Postgres' }] });
const second = question({ id: 'q2', body: 'Which colours?', taskIds: [], multiple: true, options: [{ label: 'Red' }, { label: 'Blue' }] });
const ANSWER = 'POST /api/questions/q1/answer';
const SEND = 'POST /api/projects/p1/messages';
const sendKeys = { key: 'Enter', ctrlKey: true };

const setup = async (questions: QuestionView[] = [first], more = {}) => {
  const app = await openApp('/projects/p1', {
    'GET /api/overview': overview({ questions }),
    'GET /api/projects/p1/snapshot': snapshot({ questions, tasks: [task({ title: 'Prices' })] }),
    'GET /api/sessions/s1/timeline': { items: questions.map((row, index) => ({ kind: 'question', seq: index + 1, at: T0, question: row })), nextBefore: null, seq: 10 },
    [ANSWER]: question({ answer: 'SQLite' }),
    [SEND]: message(),
    ...more,
  });
  return { ...app, answered: (row: QuestionView, seq = 11) => act(() => app.daemon.sendEvents(event(seq, 'question.answered', { question: { ...row, answer: 'Yes', answeredAt: T0 } }))) };
};
const card = () => screen.getByRole('group', { name: 'needs.question_for_you' });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });

beforeEach(installLayout);
afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OwnerDock', () => {
  it('should have the card outside the conversation, which keeps only a line', async () => {
    const { answered } = await setup();
    const conversation = within(screen.getByRole('region', { name: 'session.messages' }));

    expect(conversation.queryByRole('group')).toBeNull();
    expect(conversation.getByText(/needs\.waits_for_you/).textContent).toContain('Which database?');
    fireEvent.click(conversation.getByRole('button', { name: 'needs.show_item' }));
    expect(document.activeElement).toBe(card());

    answered(first);
    await settle();
    expect(screen.queryByRole('group', { name: 'needs.question_for_you' })).toBeNull();
    expect(conversation.getByText('Yes')).toBeTruthy();
  });

  it('should put it away without an answer, still count it, and bring it back with one press', async () => {
    const { daemon } = await setup();

    fireEvent.click(button('needs.put_away'));

    expect(screen.queryByRole('group', { name: 'needs.question_for_you' })).toBeNull();
    expect(daemon.changes()).toEqual([]);
    expect(screen.getByText('needs.strip')).toBeTruthy();
    // The keys must not answer what isn't in view.
    fireEvent.keyDown(input(), sendKeys);
    await settle();
    expect(daemon.changes()).toEqual([]);

    expect(document.activeElement).toBe(button('needs.waiting needs.show'));
    fireEvent.click(button('needs.waiting needs.show'));
    expect(document.activeElement).toBe(card());
  });

  it('should come back with a question that is new', async () => {
    const { daemon } = await setup();
    fireEvent.click(button('needs.put_away'));

    act(() => daemon.sendEvents(event(11, 'question.created', { question: second })));
    await settle();

    expect(within(card()).getByText('Which colours?')).toBeTruthy();
  });

  it('should go through several, keep what is ticked, and go on with the next one after an answer', async () => {
    const { answered } = await setup([first, second]);
    expect(within(card()).getByText('Which database?')).toBeTruthy();
    fireEvent.click(button('needs.next'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'B Blue' }));
    fireEvent.click(button('needs.previous'));
    fireEvent.click(button('needs.next'));
    expect(document.activeElement).toBe(button('needs.next'));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'B Blue' }).checked).toBe(true);

    // Another device answers the first one: the one in view stays.
    answered(first);
    await settle();
    expect(within(card()).getByText('Which colours?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'needs.next' })).toBeNull();
  });

  describe('several questions', () => {
    const SEND_ALL = 'POST /api/projects/p1/answers';
    const bundled = (answered = ['q1', 'q2']) => setup([first, second], { [SEND_ALL]: { answered } });
    const sendAll = () => button('needs.send_answers');

    it('should keep each answer, go on with the next question and send all of them at once', async () => {
      const { daemon } = await bundled();
      expect(screen.getByText('needs.bundle')).toBeTruthy();
      expect(sendAll().disabled).toBe(true);

      fireEvent.click(button('Postgres'));
      await settle();
      expect(daemon.changes()).toEqual([]);
      expect(within(card()).getByText('Which colours?')).toBeTruthy();
      expect(document.activeElement).toBe(card());

      fireEvent.click(screen.getByRole('checkbox', { name: 'B Blue' }));
      fireEvent.click(button(/needs\.keep_answer/));
      expect(button('needs.kept').disabled).toBe(true);
      expect(document.activeElement).toBe(sendAll());
      fireEvent.click(sendAll());
      await settle();
      expect(daemon.changes()).toEqual([
        { call: SEND_ALL, body: { answers: [{ questionId: 'q1', given: { chosen: ['Postgres'] } }, { questionId: 'q2', given: { chosen: ['Blue'] } }] } },
      ]);
      expect(window.sessionStorage.getItem('answer/q1') ?? null).toBeNull();
    });

    it('should show what is kept, and let it be changed or taken back', async () => {
      await bundled();
      fireEvent.click(button('Postgres'));
      fireEvent.click(button('needs.previous'));
      expect(button('Postgres').getAttribute('aria-pressed')).toBe('true');
      expect(sendAll().disabled).toBe(false);

      fireEvent.click(button('Postgres'));
      expect(sendAll().disabled).toBe(true);
    });

    it('should never send a ticked answer that was changed and not kept again', async () => {
      const { daemon } = await bundled();
      fireEvent.click(button('needs.next'));
      fireEvent.click(screen.getByRole('checkbox', { name: 'B Blue' }));
      fireEvent.click(button(/needs\.next_question/));
      fireEvent.click(button('needs.next'));
      fireEvent.click(screen.getByRole('checkbox', { name: 'A Red' }));

      expect(sendAll().disabled).toBe(true);
      expect(daemon.changes()).toEqual([]);
    });

    it('should keep the answers when sending fails', async () => {
      const { daemon } = await setup([first, second], { [SEND_ALL]: failWith('internal') });
      fireEvent.click(button('Postgres'));
      fireEvent.click(sendAll());
      await settle();
      expect(daemon.changes()).toHaveLength(1);
      expect(sendAll().disabled).toBe(false);
    });

    it('should say when one of them had an answer already', async () => {
      await bundled(['q2']);
      fireEvent.click(button('Postgres'));
      fireEvent.click(screen.getByRole('checkbox', { name: 'B Blue' }));
      fireEvent.click(button(/needs\.keep_answer/));
      fireEvent.click(sendAll());
      await settle();
      expect(screen.getByText('needs.some_answered_elsewhere')).toBeTruthy();
    });
  });

  it('should name the worker that asks', async () => {
    await setup([question({ askedBy: 'task:t1' })]);

    expect(within(card()).getByText('needs.asked_by')).toBeTruthy();
  });

  it('should tell the device whose answer came second', async () => {
    await setup([first], { [ANSWER]: failWith('conflict') });
    fireEvent.click(button('Postgres'));
    await settle();

    expect(screen.getByText('needs.answered_elsewhere')).toBeTruthy();
  });

  describe('the keys in the message box', () => {
    it('should never answer while there is a message', async () => {
      const { daemon } = await setup();
      fireEvent.change(input(), { target: { value: 'Hello' } });
      fireEvent.keyDown(input(), { key: 'Enter' });
      await settle();
      fireEvent.change(input(), { target: { value: 'Hello again' } });
      fireEvent.keyDown(input(), sendKeys);
      await settle();

      expect(daemon.changes().map(({ call }) => call)).toEqual([SEND, SEND]);
    });

    it('should not answer with Enter alone, a held key, or a message that is only a space', async () => {
      const { daemon } = await setup();
      fireEvent.keyDown(input(), { key: 'Enter' });
      fireEvent.keyDown(input(), { ...sendKeys, repeat: true });
      fireEvent.change(input(), { target: { value: ' ' } });
      fireEvent.keyDown(input(), sendKeys);
      await settle();

      expect(daemon.changes()).toEqual([]);
    });

    it('should send the recommended option while the box is empty', async () => {
      const { daemon } = await setup();
      fireEvent.keyDown(input(), sendKeys);
      await settle();

      expect(daemon.changes()).toEqual([{ call: ANSWER, body: { chosen: ['SQLite'] } }]);
    });
  });
});
