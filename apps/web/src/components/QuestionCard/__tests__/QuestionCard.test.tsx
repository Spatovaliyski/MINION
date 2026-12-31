import type { QuestionView } from '@orc/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { DraftsProvider } from 'hooks/useDraft';
import { question } from '../../../testing/fixtures';
import { QuestionCard } from '..';

const answer = vi.fn(async () => true);
vi.mock('hooks/useDecisions', () => ({ useDecisions: () => ({ busy: false, answer }) }));

const EXPLAINED = [
  { label: 'All of it', explanation: 'Takes a day', recommended: true },
  { label: 'Red, dark', explanation: 'Takes an hour' },
];
const show = (o: Partial<QuestionView> = {}) =>
  render(
    <DraftsProvider>
      <QuestionCard question={question({ taskIds: [], ...o })} />
    </DraftsProvider>,
  );
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const card = () => screen.getByRole('group');
const write = (value: string) => {
  fireEvent.change(screen.getByLabelText('needs.answer'), { target: { value } });
};
const sendKeys = { key: 'Enter', ctrlKey: true };

beforeEach(() => vi.clearAllMocks());

describe('QuestionCard', () => {
  it('should show what an agent wrote as plain text', () => {
    const { container } = show({ context: '<b>x</b> [a](http://b.c)', options: [{ label: '<i>y</i>', explanation: '<u>z</u>' }] });

    expect(screen.getByText('<b>x</b> [a](http://b.c)')).toBeTruthy();
    expect(screen.getByText('<u>z</u>')).toBeTruthy();
    expect(container.querySelector('b, i, u, a')).toBeNull();
  });

  it('should send an option with one press, and say which one is recommended and what it means', () => {
    show({ options: EXPLAINED });
    const recommended = button('A All of it needs.choice_recommended');
    expect(document.getElementById(recommended.getAttribute('aria-describedby')!)!.textContent).toBe('Takes a day');

    fireEvent.click(button('B Red, dark'));

    expect(answer).toHaveBeenCalledExactlyOnceWith('q1', { chosen: ['Red, dark'] });
  });

  it('should mark a recommended button in words too', () => {
    show({ options: [{ label: 'Yes', recommended: true }, { label: 'No' }] });

    expect(button(/^Yes needs.choice_recommended/).className).toContain('primary');
    expect(button('No').className).toContain('secondary');
  });

  it('should send several options together, but not none', () => {
    show({ options: EXPLAINED, multiple: true });
    expect(button(/send_answer/).disabled).toBe(true);
    fireEvent.keyDown(card(), sendKeys);
    expect(answer).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'B Red, dark' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^A All of it/ }));
    fireEvent.click(button('needs.add_own'));
    write(' Soon ');
    fireEvent.click(button(/send_answer/));

    expect(answer).toHaveBeenCalledExactlyOnceWith('q1', { chosen: ['Red, dark', 'All of it'], answer: 'Soon' });
  });

  it('should offer to write another answer, without taking the focus for it', () => {
    show();
    expect(screen.queryByLabelText('needs.answer')).toBeNull();
    fireEvent.click(button('needs.write_own'));
    expect(document.activeElement).toBe(screen.getByLabelText('needs.answer'));
    write('MySQL');
    fireEvent.keyDown(screen.getByLabelText('needs.answer'), { key: 'Enter', shiftKey: true });
    expect(answer).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('needs.answer'), { key: 'Enter' });

    expect(answer).toHaveBeenCalledExactlyOnceWith('q1', { answer: 'MySQL' });
  });

  it('should have the field at once where nothing is suggested', () => {
    show({ options: [] });

    expect(screen.getByLabelText('needs.answer')).not.toBe(document.activeElement);
  });

  it('should send the recommended option with the keys, unless another answer is being written', () => {
    show({ options: EXPLAINED });
    fireEvent.keyDown(card(), { key: 'Enter' });
    fireEvent.keyDown(card(), { ...sendKeys, repeat: true });
    fireEvent.click(button('needs.write_own'));
    fireEvent.keyDown(screen.getByLabelText('needs.answer'), sendKeys);
    expect(answer).not.toHaveBeenCalled();

    fireEvent.keyDown(button('B Red, dark'), sendKeys);
    expect(answer).toHaveBeenLastCalledWith('q1', { chosen: ['All of it'] });
    write('Neither');
    fireEvent.keyDown(screen.getByLabelText('needs.answer'), sendKeys);
    expect(answer).toHaveBeenLastCalledWith('q1', { answer: 'Neither' });
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('should do nothing with the keys where nothing is recommended', () => {
    show();
    fireEvent.keyDown(card(), sendKeys);

    expect(answer).not.toHaveBeenCalled();
  });

  it('should show the answer after the question, and then what it was about', () => {
    const { container } = show({ body: 'Which one? Both work.', context: 'For the shop.', answer: 'SQLite' });

    expect([...container.querySelectorAll('p')].map(line => line.textContent)).toEqual(['Which one?', 'needs.answered SQLite', 'For the shop.', 'Both work.']);
    expect(within(container).queryByRole('button')).toBeNull();
  });
});
