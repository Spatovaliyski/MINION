import { renderHook } from '@testing-library/react';
import { useArrivals } from '../useArrivals';

const setup = (keys: string[]) => renderHook((next: string[]) => useArrivals(next), { initialProps: keys });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useArrivals', () => {
  it('should not count the rows that are there from the start', () => {
    const { result } = setup(['a', 'b']);

    expect(result.current('a')).toBe(false);
    expect(result.current('b')).toBe(false);
  });

  it('should count a row that is added at the end, for a short while', () => {
    const { result, rerender } = setup(['a']);

    rerender(['a', 'b']);
    expect(result.current('b')).toBe(true);

    vi.advanceTimersByTime(2000);
    rerender(['a', 'b']);
    expect(result.current('b')).toBe(false);
  });

  it('should count the first row of an empty list', () => {
    const { result, rerender } = setup([]);

    rerender(['a']);

    expect(result.current('a')).toBe(true);
  });

  it('should not count rows that were loaded in front', () => {
    const { result, rerender } = setup(['c']);

    rerender(['a', 'b', 'c']);

    expect(result.current('a')).toBe(false);
    expect(result.current('b')).toBe(false);
  });

  it('should not count the rows of a list that was swapped for another one', () => {
    const { result, rerender } = setup(['a', 'b']);

    rerender(['x', 'y']);

    expect(result.current('x')).toBe(false);
    expect(result.current('y')).toBe(false);
  });
});
