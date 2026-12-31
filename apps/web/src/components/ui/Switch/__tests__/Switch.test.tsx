import { fireEvent, render, screen } from '@testing-library/react';
import { Switch } from '..';

describe('Switch', () => {
  it('should toggle from its label', () => {
    const onChange = vi.fn();
    render(<Switch label="Keep awake" checked={false} onChange={onChange} />);

    fireEvent.click(screen.getByText('Keep awake'));

    expect(screen.getByRole('switch', { name: 'Keep awake' })).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('should keep a hidden label for screen readers, and take its words from outside', () => {
    const onChange = vi.fn();
    render(
      <>
        <label htmlFor="awake">Keep awake</label>
        <span id="why">While agents work</span>
        <Switch hideLabel id="awake" describedBy="why" label="Keep awake" hint="Not shown" checked={false} onChange={onChange} />
      </>,
    );

    fireEvent.click(screen.getByText('Keep awake'));

    expect(screen.getByRole('switch', { name: 'Keep awake', description: 'While agents work' })).toBeTruthy();
    expect(screen.queryByText('Not shown')).toBeNull();
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('should put the label before the switch where asked', () => {
    const { container } = render(<Switch isLabelFirst label="All projects" checked={false} onChange={vi.fn()} />);

    expect(container.firstElementChild!.classList).toContain('label-first');
  });
});
