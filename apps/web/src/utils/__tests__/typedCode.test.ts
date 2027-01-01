import { isHomeAddress, typedCode, typedLinkCode, typedNumber } from '../typedCode';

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

describe('typedLinkCode', () => {
  it.each([
    ['ABCD-2345-EFGH-6789', 'ABCD-2345-EFGH-6789'],
    [' abcd 2345efgh 6789', 'ABCD-2345-EFGH-6789'],
    ['ABCD-2345', null],
    ['ABCD-2345-EFGH-67899', null],
    ['', null],
  ])('should read %s as %s', (text, expected) => {
    expect(typedLinkCode(text)).toBe(expected);
  });
});

describe('typedNumber', () => {
  it.each([
    ['123456', '123456'],
    [' 012 345 ', '012345'],
    ['12345', null],
    ['12345a', null],
  ])('should read %s as %s', (text, expected) => {
    expect(typedNumber(text)).toBe(expected);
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
