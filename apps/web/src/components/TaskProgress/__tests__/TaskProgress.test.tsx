import { render, screen } from '@testing-library/react';
import type { ShownStatus } from 'utils/taskStatus';
import { TaskProgress } from '..';

// The numbers matter here, so the words come with them.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key) }),
}));

const words = (done: number, total: number) => `task.progress ${JSON.stringify({ done, total })}`;
const blocks = (container: HTMLElement) => [...container.querySelectorAll('.block')].map(block => block.classList[1]);

describe('TaskProgress', () => {
  it('should draw one block for each task, finished first, in the colour of its state', () => {
    const { container } = render(<TaskProgress statuses={['waiting', 'needs_you', 'merging', 'working', 'done', 'failed', 'review', 'checking', 'done']} />);

    expect(blocks(container)).toEqual(['done', 'done', 'agent', 'pipe', 'pipe', 'pipe', 'you', 'broken', 'nobody']);
    expect(screen.getByText(words(2, 9))).toBeTruthy();
    expect(container.querySelector('.bar')!.getAttribute('aria-hidden')).toBe('true');
    expect(container.textContent).not.toContain('%');
  });

  it('should say what goes on, and what each colour means on hover and for a screen reader', () => {
    const { container } = render(<TaskProgress statuses={['waiting', 'checking', 'checking', 'working']} />);

    expect(container.querySelector('.more')!.textContent).toBe(', task.progress_more.checking {"number":2}');
    const legend = container.firstElementChild!.getAttribute('title')!;
    for (const [state, number] of [['working', 1], ['checking', 2], ['waiting', 1]]) expect(legend).toContain(`task.progress_parts.${state} ${JSON.stringify({ number }).replaceAll('"', '\\"')}`);
    expect(container.querySelector('.legend')!.textContent).toContain(legend);
  });

  it('should not count closed and cancelled tasks', () => {
    const { container } = render(<TaskProgress statuses={['done', 'closed', 'cancelled', 'waiting']} />);

    expect(blocks(container)).toEqual(['done', 'nobody']);
    expect(screen.getByText(words(1, 2))).toBeTruthy();
  });

  it('should keep the blocks up to 24 tasks and only the words beyond', () => {
    const many = (count: number) => Array<ShownStatus>(count).fill('waiting');
    const { container, rerender } = render(<TaskProgress statuses={many(24)} />);
    expect(blocks(container)).toHaveLength(24);

    rerender(<TaskProgress statuses={many(25)} />);

    expect(container.querySelector('.bar')).toBeNull();
    expect(screen.getByText(words(0, 25))).toBeTruthy();
  });

  it.each([[[]], [['cancelled', 'closed'] as ShownStatus[]]])('should show nothing where no task counts: %j', statuses => {
    const { container } = render(<TaskProgress statuses={statuses} />);

    expect(container.firstElementChild).toBeNull();
  });

  it('should put the words after a short bar', () => {
    const { container } = render(<TaskProgress statuses={['done']} title="left out" className="mine" />);

    const progress = container.firstElementChild!;
    expect(progress.classList).toContain('inline');
    expect(progress.classList).toContain('mine');
    expect([...progress.children].map(child => child.className)).toEqual(['bar', 'words']);
    expect(screen.queryByText('left out')).toBeNull();
  });

  it('should put what it is for and the words above a wide bar', () => {
    const { container } = render(<TaskProgress variant="wide" title="Add search" statuses={['done']} />);

    const [head, bar] = container.firstElementChild!.children;
    expect(head!.textContent).toContain(`Add search${words(1, 1)}`);
    expect(bar!.className).toBe('bar');
  });

  it('should still say how many are done above a wide bar without a title', () => {
    const { container } = render(<TaskProgress variant="wide" statuses={['done', 'working']} />);

    expect(container.querySelector('.title')).toBeNull();
    expect(container.querySelector('.head')!.textContent).toContain(words(1, 2));
  });
});
