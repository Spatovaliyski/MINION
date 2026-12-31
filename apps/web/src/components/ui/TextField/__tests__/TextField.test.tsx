import { render, screen } from '@testing-library/react';
import { Select } from '../../Select';
import { TextArea } from '../../TextArea';
import { TextField } from '..';

describe('form fields', () => {
  it.each([
    ['TextField', <TextField label="Name" hint="Short" error="Required" />],
    ['TextArea', <TextArea label="Name" hint="Short" error="Required" />],
    ['Select', <Select label="Name" hint="Short" error="Required" options={[{ value: 'a', label: 'A' }]} />],
  ])('%s should be labelled and describe its error in place of the hint', (_, field) => {
    render(field);

    const control = screen.getByLabelText('Name');

    expect(document.getElementById(control.getAttribute('aria-describedby')!)!.textContent).toBe('Required');
    expect(screen.queryByText('Short')).toBeNull();
    expect(control.getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['TextField', <TextField label="Name" error="Required" aria-describedby="beside" />],
    ['TextArea', <TextArea label="Name" error="Required" aria-describedby="beside" />],
    ['Select', <Select label="Name" error="Required" aria-describedby="beside" options={[{ value: 'a', label: 'A' }]} />],
  ])('%s should keep what else describes it, before its own line', (_, field) => {
    render(field);

    const [beside, note] = screen.getByLabelText('Name').getAttribute('aria-describedby')!.split(' ');

    expect(beside).toBe('beside');
    expect(document.getElementById(note!)!.textContent).toBe('Required');
  });

  it('should describe its hint while nothing is wrong', () => {
    render(<TextField label="Name" hint="Short" />);

    const control = screen.getByLabelText('Name');

    expect(document.getElementById(control.getAttribute('aria-describedby')!)!.textContent).toBe('Short');
    expect(control.getAttribute('aria-invalid')).toBeNull();
  });
});
