import { fireEvent, render, screen } from '@testing-library/react';
import { SegmentedControl } from '..';

const options = [
  { value: 'queue', label: 'Queue' },
  { value: 'interrupt', label: 'Interrupt' },
] as const;

describe('SegmentedControl', () => {
  it('should be one radio group that reports the chosen value', () => {
    const onChange = vi.fn();
    render(<SegmentedControl label="Mode" options={options} value="queue" onChange={onChange} />);

    fireEvent.click(screen.getByRole('radio', { name: 'Interrupt' }));

    expect(screen.getByRole('group', { name: 'Mode' })).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Queue' }) as HTMLInputElement).checked).toBe(true);
    expect(onChange).toHaveBeenCalledWith('interrupt');
  });
});
