import { render, screen } from '@testing-library/react';
import { StatusMark } from '..';

describe('StatusMark', () => {
  it('should say the state beside its icon', () => {
    const { container } = render(<StatusMark tone="ok" label="Connected" />);

    expect(screen.getByText('Connected').className).toBe('');
    expect(container.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(container.firstElementChild!.getAttribute('title')).toBeNull();
  });

  it('should keep the word for a tooltip and a screen reader where only the icon shows', () => {
    render(<StatusMark tone="off" label="Paused" isIconOnly />);

    expect(screen.getByText('Paused').className).toBe('hidden');
    expect(screen.getByTitle('Paused').classList).toContain('off');
  });
});
