import { fireEvent, render, screen } from '@testing-library/react';
import { groupUsage } from '../../../testing/fixtures';
import { TokenTotals } from '..';

const show = (groups: TokenTotals.Props['groups'], open = false) => {
  const onToggle = vi.fn();
  render(<TokenTotals scope="goal" groups={groups} open={open} onToggle={onToggle} />);
  return { onToggle };
};
const rows = () => screen.getAllByRole('row').map(row => [...row.children].map(cell => cell.textContent));

describe('TokenTotals', () => {
  it('should show nothing while no turn has ended', () => {
    show([]);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('should be one line until it is opened', () => {
    const { onToggle } = show([groupUsage()]);

    const line = screen.getByRole('button', { name: 'tokens.goal.summary' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(line);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it('should say who used what, with reused input apart, and add it all up', () => {
    show([groupUsage(), groupUsage({ group: 'worker', usage: { inputTokens: 40_000, cachedTokens: 1000, cacheWriteTokens: 0, outputTokens: 1 } })], true);

    expect(rows().slice(1)).toEqual([
      ['tokens.group.lead', '1,200', '9,000', '300'],
      ['tokens.group.worker', '40,000', '1,000', '1'],
      ['tokens.all', '41,200', '10,000', '301'],
    ]);
    expect(screen.queryByText('tokens.unreported')).toBeNull();
  });

  it('should say that the total is incomplete when a turn reported nothing', () => {
    show([groupUsage({ turns: 2, unreported: 1 }), groupUsage({ group: 'worker', unreported: 1, usage: { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } })], true);

    expect(screen.getByRole('button').textContent).toBe('tokens.goal.summary · tokens.incomplete');
    // Never a zero for what nobody said.
    expect(rows().slice(1)).toEqual([
      ['tokens.partly', '1,200', '9,000', '300'],
      ['tokens.group.worker', 'tokens.not_reported'],
      ['tokens.partly', '1,200', '9,000', '300'],
    ]);
    expect(screen.getByText('tokens.unreported')).toBeTruthy();
  });

  it('should show no numbers when no turn reported any', () => {
    show([groupUsage({ unreported: 1, usage: { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } })]);
    expect(screen.getByRole('button').textContent).toBe('tokens.goal.none');
  });
});
