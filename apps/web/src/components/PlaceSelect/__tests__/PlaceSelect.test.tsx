import { fireEvent, render, screen } from '@testing-library/react';
import { machine } from '../../../testing/fixtures';
import { PlaceSelect } from '..';

const machines = [machine({ id: 'm1', name: 'MacBook' }), machine({ id: 'm2', name: 'Studio' })];
vi.mock('hooks/useMachines', () => ({ useMachineName: () => (id: string) => machines.find(row => row.id === id)?.name }));

const helpers = ['m1', 'm2'].map(machineId => ({ machineId, sendIgnoredFiles: false }));
const show = (o: Partial<PlaceSelect.Props> = {}) => {
  const onChange = vi.fn();
  render(<PlaceSelect project={{ helpers }} value={null} onChange={onChange} {...o} />);
  return { onChange, control: screen.queryByRole<HTMLSelectElement>('combobox', { name: 'linked.place.label' }) };
};

describe('PlaceSelect', () => {
  it('should offer what the project does, this computer and each helper by name', () => {
    const { control, onChange } = show();
    expect([...control!.options].map(({ text }) => text)).toEqual(['linked.place.project.auto', 'linked.this_computer', 'MacBook', 'Studio']);
    expect(control!.value).toBe('');
    fireEvent.change(control!, { target: { value: 'm2' } });
    fireEvent.change(control!, { target: { value: 'here' } });
    expect(onChange.mock.calls).toEqual([['m2'], ['here']]);
  });

  it('should say that a task waits for the computer that was chosen, and go back to the project', () => {
    const { control, onChange } = show({ value: 'm1', project: { helpers, runsOn: 'here' } });
    expect(control!.value).toBe('m1');
    expect(screen.getByText('linked.place.waits')).toBeTruthy();
    expect(control!.options[0]!.text).toBe('linked.place.project.here');
    fireEvent.change(control!, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('should not claim a computer that no longer works for the project', () => {
    expect(show({ value: 'gone' }).control!.value).toBe('');
  });

  it('should be nothing without a linked computer', () => {
    expect(show({ project: {}, value: 'here' }).control).toBeNull();
  });
});
