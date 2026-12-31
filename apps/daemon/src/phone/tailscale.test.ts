import { describe, expect, it } from 'vitest';
import { readRoute } from './tailscale.ts';

const HOST = 'pc.example.ts.net';
const free = { target: null, other: null, isPublic: false };
const web = (handlers: Record<string, unknown>, host = HOST) => ({ TCP: { '443': { HTTPS: true } }, Web: { [`${host}:443`]: { Handlers: handlers } } });

describe('readRoute', () => {
  it.each([null, {}, { TCP: null, Web: null }])('sees a free address in %j', config => expect(readRoute(config, HOST)).toEqual(free));

  it('ignores other ports, and names this PC had before', () => {
    expect(readRoute({ TCP: { '8443': { HTTPS: true } }, Web: { [`${HOST}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }, HOST)).toEqual(free);
    expect(readRoute(web({ '/': { Proxy: 'http://127.0.0.1:3000' } }, 'old.example.ts.net'), HOST)).toEqual(free);
  });

  it('names the program behind the address', () => {
    expect(readRoute(web({ '/': { Proxy: 'http://127.0.0.1:3000/' } }), HOST)).toEqual({ ...free, target: 'http://127.0.0.1:3000' });
  });

  it.each([
    [web({ '/': { Path: 'C:\\Photos' } }), 'the folder C:\\Photos'],
    [web({ '/': { Text: 'hello' } }), 'a fixed answer'],
    [web({ '/': { Proxy: 'http://127.0.0.1:1' }, '/api': { Proxy: 'http://127.0.0.1:2' } }), '/api leads to http://127.0.0.1:2'],
    [{ TCP: { '443': { TCPForward: '127.0.0.1:5432' } } }, 'whole port'],
    [{ Foreground: { session: web({ '/': { Proxy: 'http://127.0.0.1:3000' } }) } }, 'running in a terminal'],
  ])('names anything else in %j', (config, text) => expect(readRoute(config, HOST).other).toContain(text));

  it('keeps seeing our own route behind a command in a terminal', () => {
    const config = { ...web({ '/': { Proxy: 'http://127.0.0.1:4327' } }), Foreground: { session: web({ '/': { Proxy: 'http://127.0.0.1:3000' } }) } };
    expect(readRoute(config, HOST)).toMatchObject({ target: 'http://127.0.0.1:4327', other: expect.stringContaining('terminal') });
  });

  it('notices that the address is public, also through a command in a terminal', () => {
    const open = { ...web({ '/': { Proxy: 'http://127.0.0.1:3000' } }), AllowFunnel: { [`${HOST}:443`]: true } };
    expect(readRoute(open, HOST).isPublic).toBe(true);
    expect(readRoute({ Foreground: { session: open } }, HOST).isPublic).toBe(true);
  });

  it.each([[{ version: '2', routes: [] }], [{ Web: 'none' }], ['text']])('refuses to guess about %j', config => expect(() => readRoute(config, HOST)).toThrow());
});
