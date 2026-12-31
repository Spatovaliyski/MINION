import { describe, expect, it } from 'vitest';
import { isWebLink, isWithin, parseAddress } from './address.ts';

describe('parseAddress', () => {
  it.each([
    ['pc.tail1234.ts.net', 'https://pc.tail1234.ts.net'],
    ['  https://my-pc.local:4337/ ', 'https://my-pc.local:4337'],
    ['192.168.1.20:4337', 'https://192.168.1.20:4337'],
    ['https://pc.local:4337/board?x=1', 'https://pc.local:4337'],
  ])('opens the front page of %s', (text, origin) => {
    expect(parseAddress(text)).toEqual({ origin, startUrl: `${origin}/` });
  });

  it('keeps a pasted pairing link whole', () => {
    expect(parseAddress('https://pc.ts.net/pair#code=abcDEF123')).toEqual({ origin: 'https://pc.ts.net', startUrl: 'https://pc.ts.net/pair#code=abcDEF123' });
  });

  it.each(['', '   ', 'not an address', 'http://pc.local:4337', 'ftp://pc.local', 'file:///C:/secret', 'https://user:pass@pc.local', 'javascript:alert(1)'])(
    'refuses %j',
    text => {
      expect(parseAddress(text)).toBeNull();
    },
  );

  it('allows plain HTTP only for this computer', () => {
    expect(parseAddress('http://minion.localhost:4317')?.origin).toBe('http://minion.localhost:4317');
  });
});

describe('navigation', () => {
  it('stays on the same site only', () => {
    expect(isWithin('https://pc.local:4337/board', 'https://pc.local:4337')).toBe(true);
    expect(isWithin('https://pc.local:4337.evil.example/', 'https://pc.local:4337')).toBe(false);
    expect(isWithin('https://pc.local/', 'https://pc.local:4337')).toBe(false);
    expect(isWithin('nonsense', 'https://pc.local:4337')).toBe(false);
  });

  it('hands only web links to the browser', () => {
    expect(isWebLink('https://tailscale.com/download')).toBe(true);
    expect(isWebLink('file:///C:/Windows/System32/calc.exe')).toBe(false);
    expect(isWebLink('ms-settings:network')).toBe(false);
  });
});
