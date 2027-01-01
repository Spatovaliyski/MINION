import { expect, it } from 'vitest';
import { placesOf } from './places.ts';

it('never does here what belongs to another computer', () => {
  let there: string | null = null;
  const on = placesOf('local', () => there);
  expect(on(null)).toBe('local');
  expect(() => on('mac')).toThrow(expect.objectContaining({ code: 'unavailable', why: 'lost' }));
  there = 'over the link';
  expect(on('mac')).toBe('over the link');
  expect(on(null)).toBe('local');
});
