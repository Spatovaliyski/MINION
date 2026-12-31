import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { account, model } from '../../../testing/fixtures';
import { EffortSelect } from '..';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const opus = model('opus', 'Opus', { isDefault: true, efforts: ['high', 'low'] });
const haiku = model('haiku', 'Haiku', { efforts: [] });
const claude = account({ provider: 'claude', alias: 'Claude Work', models: [opus, haiku] });

const offered = () => screen.queryAllByRole('option').map(option => (option as HTMLOptionElement).value);

describe('EffortSelect', () => {
  it.each([
    ['the usual model', null],
    ['Auto', 'auto'],
    ['a named model', 'opus'],
  ])('should offer the levels for %s, lowest first', (_name, chosen) => {
    render(<EffortSelect account={claude} model={chosen} value={undefined} onChange={vi.fn()} />);
    expect(offered()).toEqual(['', 'low', 'high']);
  });

  it('should show nothing for a model without levels', () => {
    render(<EffortSelect account={claude} model="haiku" value={undefined} onChange={vi.fn()} />);
    expect(offered()).toEqual([]);
  });

  it('should keep a saved level that the model does not have', () => {
    render(<EffortSelect account={claude} model="haiku" value="high" onChange={vi.fn()} />);
    expect(offered()).toEqual(['', 'high']);
  });

  it('should report the choice, and the usual one as none', () => {
    const onChange = vi.fn();
    render(<EffortSelect account={claude} model={null} value="low" onChange={onChange} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'high' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });
    expect(onChange.mock.calls).toEqual([['high'], [undefined]]);
  });
});
