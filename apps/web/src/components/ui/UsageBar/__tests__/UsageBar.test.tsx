import { render, screen } from '@testing-library/react';
import { UsageBar } from '..';

const NOW = 1_000_000_000;
const MINUTE = 60_000;

const setup = (props: Partial<UsageBar.Props> = {}) =>
  render(<UsageBar label="Weekly" usedPct={39} observedAt={NOW} resetsAt={NOW + 60 * MINUTE} now={NOW} {...props} />);

const bar = () => screen.queryByRole('progressbar') as HTMLProgressElement | null;

describe('UsageBar', () => {
  it.each([
    [79, null],
    [80, 'usage.level.warn'],
    [89, 'usage.level.warn'],
    [90, 'usage.level.windDown'],
    [96, 'usage.level.windDown'],
    [97, 'usage.level.stop'],
  ])('should explain %i%% in words', (usedPct, text) => {
    setup({ usedPct });

    expect(bar()!.value).toBe(usedPct);
    expect(screen.queryByText(/^usage\.level/)?.textContent ?? null).toBe(text);
  });

  it('should say a warning and the reset time in one line where asked to', () => {
    setup({ usedPct: 84, isOneLine: true });

    expect(screen.getByText('usage.level.with_reset')).toBeTruthy();
    expect(screen.queryByText('usage.resets')).toBeNull();
  });

  it('should keep the reset time on its own line while there is nothing to warn of', () => {
    setup({ usedPct: 30, isOneLine: true });

    expect(screen.getByText('usage.resets')).toBeTruthy();
  });

  it('should cap the bar at full', () => {
    setup({ usedPct: 130 });

    expect(bar()!.value).toBe(100);
  });

  it('should not pretend that unknown usage is zero', () => {
    setup({ usedPct: null });

    expect(bar()).toBeNull();
    expect(screen.getByRole('img', { name: 'Weekly: usage.unknown' })).toBeTruthy();
    expect(screen.getByText('usage.unknown')).toBeTruthy();
  });

  it('should say when the reading is old', () => {
    setup({ observedAt: NOW - 16 * MINUTE });

    expect(screen.getByText('usage.stale')).toBeTruthy();
  });

  it('should not claim a block after the reset time has passed', () => {
    setup({ usedPct: 99, resetsAt: NOW - MINUTE });

    expect(screen.queryByText('usage.level.stop')).toBeNull();
    expect(screen.getByText('usage.reset_passed')).toBeTruthy();
  });
});
