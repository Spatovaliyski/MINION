import { render, screen } from '@testing-library/react';
import type { ShownStatus } from 'utils/taskStatus';
import { TaskState } from '..';

/** What each state shows: its lucide icon and whose colour it has. */
const STATES: [ShownStatus, string, string][] = [
  ['working', 'loader-circle', 'agent'],
  ['waiting', 'circle-dashed', 'nobody'],
  ['checking', 'list-checks', 'pipe'],
  ['review', 'eye', 'pipe'],
  ['merging', 'git-merge', 'pipe'],
  ['needs_you', 'circle-alert', 'you'],
  ['done', 'circle-check', 'done'],
  ['closed', 'circle-minus', 'nobody'],
  ['cancelled', 'circle-slash', 'nobody'],
  ['failed', 'circle-x', 'broken'],
];

describe('TaskState', () => {
  it.each(STATES)('should show %s as an icon, a word and a colour', (status, icon, tone) => {
    const { container } = render(<TaskState status={status} />);

    const svg = container.querySelector('svg')!;
    expect(screen.getByText(`task.status.${status}`)).toBeTruthy();
    expect(svg.getAttribute('class')).toContain(`lucide-${icon}`);
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(container.firstElementChild!.classList).toContain(tone);
  });

  it.each(STATES)('should turn the icon only while somebody works: %s', (status) => {
    const { container } = render(<TaskState status={status} />);

    expect(container.querySelector('svg')!.classList.contains('spin')).toBe(status === 'working');
  });

  it('should show a turning ring in the colour of the state while a check runs', () => {
    const { container, rerender } = render(<TaskState status="checking" isMoving />);
    const svg = () => container.querySelector('svg')!;
    expect(svg().getAttribute('class')).toContain('lucide-loader-circle');
    expect(svg().classList.contains('spin')).toBe(true);
    expect(container.firstElementChild!.classList).toContain('pipe');

    // While the PC is away, nobody knows whether it still runs.
    rerender(<TaskState status="checking" isMoving isStill />);
    expect(svg().getAttribute('class')).toContain('lucide-list-checks');
    expect(svg().classList.contains('spin')).toBe(false);
  });

  it('should not turn the icon where it only names the state', () => {
    const { container } = render(<TaskState status="working" isStill />);

    expect(container.querySelector('svg')!.classList.contains('spin')).toBe(false);
  });

  it('should take other words for a state', () => {
    render(<TaskState status="working" label="Waits for 2 workers" className="mine" />);

    expect(screen.getByText('Waits for 2 workers').parentElement!.className).toContain('mine');
    expect(screen.queryByText('task.status.working')).toBeNull();
  });

  it('should keep the word for screen readers and the pointer where only the icon shows', () => {
    const { container } = render(<TaskState status="needs_you" isIconOnly />);

    expect(screen.getByText('task.status.needs_you').className).toBe('hidden');
    expect(container.firstElementChild!.getAttribute('title')).toBe('task.status.needs_you');
    expect(container.firstElementChild!.classList).toContain('iconOnly');
  });

  it('should say the whole word on hover, which a short line may cut off', () => {
    const { container } = render(<TaskState status="working" label="Read the styles and list the rows that can break" />);

    expect(container.firstElementChild!.getAttribute('title')).toBe('Read the styles and list the rows that can break');
    expect(screen.getByText('Read the styles and list the rows that can break').className).toBe('word');
  });

  it('should stay under a link that covers its row while the word shows', () => {
    const { container } = render(<TaskState status="needs_you" />);

    expect(container.firstElementChild!.classList).not.toContain('iconOnly');
  });
});
