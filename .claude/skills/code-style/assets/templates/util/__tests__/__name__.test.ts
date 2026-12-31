import { __name__ } from '../__name__';

describe('__name__', () => {
  it.each([
    [0, 'none'],
    [3, 'few'],
    [10, 'many'],
  ])('should classify %s as %s', (input, expected) => {
    expect(__name__(input)).toEqual(expected);
  });
});
