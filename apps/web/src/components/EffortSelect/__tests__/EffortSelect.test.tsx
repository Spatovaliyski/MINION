import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AUTO_EFFORT } from '@orc/contracts';
import { account, levels, model } from '../../../testing/fixtures';
import { EffortSelect } from '..';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const opus = model('opus', 'Opus', { isDefault: true, efforts: levels('low', 'high') });
const haiku = model('haiku', 'Haiku', { efforts: [] });
const claude = account({ provider: 'claude', alias: 'Claude Work', models: [opus, haiku] });

const show = (o: Partial<EffortSelect.Props> = {}) => render(<EffortSelect account={claude} model={null} value={undefined} canBeAuto={false} isOwners={false} onChange={vi.fn()} {...o} />);
const offered = () => screen.queryAllByRole('option').map(option => (option as HTMLOptionElement).value);

describe('EffortSelect', () => {
  it.each([
    ['the usual model', null],
    ['Auto', 'auto'],
    ['a named model', 'opus'],
  ])('should offer the levels for %s, in the order of the provider', (_name, chosen) => {
    show({ model: chosen });
    expect(offered()).toEqual(['', 'low', 'high']);
  });

  it('should show nothing for a model without levels', () => {
    show({ model: 'haiku' });
    expect(offered()).toEqual([]);
  });

  it('should keep a saved level that the model does not have', () => {
    show({ model: 'haiku', value: 'high' });
    expect(offered()).toEqual(['', 'high']);
  });

  it('should offer a level that this app has never seen, with the words of its provider', () => {
    const onChange = vi.fn();
    const made = [{ id: 'hyper-drive', name: 'Hyperdrive', description: '9x usage', mark: 'recommended' as const }, { id: 'auto', name: 'Automatic' }];
    show({ account: account({ alias: 'Made up', models: [model('m', 'M', { isDefault: true, efforts: made })] }), value: 'auto', canBeAuto: true, onChange });

    expect(offered()).toEqual([AUTO_EFFORT, '', 'hyper-drive', 'auto']);
    expect(screen.getByRole('option', { name: 'team.effort.described' })).toBeTruthy();
    // Its own "auto" isn't the choice of the Manager.
    expect(screen.getByRole<HTMLOptionElement>('option', { name: 'Automatic' }).selected).toBe(true);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'hyper-drive' } });
    expect(onChange).toHaveBeenCalledWith('hyper-drive');
  });

  it('should offer Auto only where a task can choose, but keep it where it was saved', () => {
    show();
    expect(offered()).not.toContain(AUTO_EFFORT);
    cleanup();
    show({ model: 'haiku', value: AUTO_EFFORT });
    expect(offered()).toEqual([AUTO_EFFORT, '']);
  });

  it('should report the choice, and the usual one as none', () => {
    const onChange = vi.fn();
    show({ value: 'low', onChange });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'high' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });
    expect(onChange.mock.calls).toEqual([['high'], [undefined]]);
  });
});
