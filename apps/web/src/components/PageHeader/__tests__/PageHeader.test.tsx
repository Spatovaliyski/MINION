import { render, screen } from '@testing-library/react';
import { PageHeader } from '..';

describe('PageHeader', () => {
  it('should give the page its one heading', () => {
    const { container } = render(<PageHeader title="Team" />);

    expect(screen.getByRole('heading', { level: 1, name: 'Team' })).toBeTruthy();
    expect(container.querySelector('p')).toBeNull();
    expect(container.querySelector('.actions')).toBeNull();
  });

  it('should say what the page is for and offer what can be done with it', () => {
    render(<PageHeader title="Team" description="Who does the work." actions={<button type="button">Add role</button>} />);

    expect(screen.getByText('Who does the work.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add role' })).toBeTruthy();
  });
});
