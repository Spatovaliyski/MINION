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

describe('QuestionDock', () => {
  it('should have the card outside the conversation, which keeps only a line', async () => {
    const { answered } = await setup();
    const conversation = within(screen.getByRole('region', { name: 'session.messages' }));

    expect(conversation.queryByRole('group')).toBeNull();
    expect(conversation.getByText(/needs\.waits_for_you/).textContent).toContain('Which database?');
    fireEvent.click(conversation.getByRole('button', { name: 'needs.show_question' }));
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

    expect(document.activeElement).toBe(button('needs.open_questions needs.show'));
    fireEvent.click(button('needs.open_questions needs.show'));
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
    fireEvent.click(button('needs.next_question'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'B Blue' }));
    fireEvent.click(button('needs.previous_question'));
    fireEvent.click(button('needs.next_question'));
    expect(document.activeElement).toBe(button('needs.next_question'));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'B Blue' }).checked).toBe(true);

    // Another device answers the first one: the one in view stays.
    answered(first);
    await settle();
    expect(within(card()).getByText('Which colours?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'needs.next_question' })).toBeNull();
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
