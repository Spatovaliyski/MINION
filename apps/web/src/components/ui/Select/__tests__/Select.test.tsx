import { fireEvent, render, screen } from '@testing-library/react';

const OPTIONS = [
  { value: 'lead', label: 'Ask the Manager' },
  { value: 'tester', label: 'Ask Tester' },
  { value: 'gone', label: 'Ask nobody', disabled: true },
];

/** The component asks the browser once, when it is loaded. */
const setup = async (isStyleable: boolean, look?: 'text') => {
  vi.resetModules();
  vi.stubGlobal('CSS', { supports: () => isStyleable });
  const { Select } = await import('..');
  const onChange = vi.fn();
  const view = render(<Select label="Ask" options={OPTIONS} value="tester" look={look} onChange={onChange} />);
  return { ...view, onChange, select: screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ask' }) };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Select', () => {
  it('should offer its options and report the choice', async () => {
    const { select, onChange } = await setup(false);

    expect([...select.options].map(option => [option.label, option.disabled])).toEqual([
      ['Ask the Manager', false],
      ['Ask Tester', false],
      ['Ask nobody', true],
    ]);
    fireEvent.change(select, { target: { value: 'lead' } });

    expect(onChange).toHaveBeenCalled();
  });

  it('should leave the closed select to a browser that draws it itself', async () => {
    const { select } = await setup(false);

    expect(select.querySelector('button')).toBeNull();
  });

  it('should be only words when it looks like text', async () => {
    const { container } = await setup(false, 'text');

    expect(container.querySelector('svg')).toBeNull();
  });

  it('should show the chosen name in an element that can cut it off', async () => {
    const { select } = await setup(true);

    expect(select.querySelector('button')?.textContent).toBe('Ask Tester');
  });
});
