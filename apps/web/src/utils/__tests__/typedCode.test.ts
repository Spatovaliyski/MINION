import { isHomeAddress, typedCode } from '../typedCode';

describe('typedCode', () => {
  it.each([
    ['ABCD-2345', 'ABCD-2345'],
    [' abcd 2345 ', 'ABCD-2345'],
    ['abcd2345', 'ABCD-2345'],
    ['ABCD-234', null],
    ['ABCD-23456', null],
    ['ABCD-2340', null],
    ['', null],
  ])('should read %s as %s', (text, expected) => {
    expect(typedCode(text)).toBe(expected);
  });
});

describe('isHomeAddress', () => {
  it.each([
    ['https:', '4337', true],
    ['https:', '', false],
    ['http:', '4317', false],
  ])('should tell %s with port "%s" apart', (protocol, port, expected) => {
    expect(isHomeAddress({ protocol, port })).toBe(expected);
  });
});
