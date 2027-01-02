import { changeBetween } from '../textChange';

describe('changeBetween', () => {
  it.each([
    ['same', 'same'],
    ['', 'new'],
    ['old', ''],
    ['one\ntwo\nthree', 'one\n2\nthree'],
    ['aaa', 'aaaa'],
    ['abab', 'ab'],
  ])('should turn %j into %j', (before, after) => {
    const { from, to, insert } = changeBetween(before, after);
    expect(before.slice(0, from) + insert + before.slice(to)).toBe(after);
  });

  it('should leave what is around it alone', () => {
    expect(changeBetween('one\ntwo\nthree', 'one\n2\nthree')).toEqual({ from: 4, to: 7, insert: '2' });
  });
});
