import { expect, it } from 'vitest';
import { onlyHere } from './places.ts';

it('never does here what belongs to another computer', () => {
  const on = onlyHere('local');
  expect(on(null)).toBe('local');
  expect(() => on('mac')).toThrow(expect.objectContaining({ code: 'unavailable' }));
});
