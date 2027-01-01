import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildUrl, deviceCookie, LOCAL_HOST_NAME, ONE_TIME_CODE_TTL_MS, routes, SOCKET_CLOSE_UNAUTHORIZED, type RouteName } from '@orc/contracts';
import { browserOn, cookieIn, pairLocal, send, startBench, type Answer, type Bench } from './testing/bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

const PHONE = 'pc.example.ts.net';
let bench: Bench;
let port: number;
let offset = 0;

beforeAll(async () => {
  bench = await startBench([], { overrides: { clock: () => Date.now() + offset } });
  ({ port } = bench.app);
  await bench.browser.call('updateMachineSettings', { body: { allowedHosts: [PHONE] } });
});
afterAll(() => bench?.stop());

const exchange = (code: string, over: { host?: string; origin?: string | null; cookie?: string } = {}): Promise<Answer> => {
  const host = over.host ?? `${LOCAL_HOST_NAME}:${port}`;
  const origin = over.origin === undefined ? `${host === PHONE ? 'https' : 'http'}://${host}` : over.origin;
  return send(port, { method: 'POST', path: '/api/auth/exchange', host, origin, cookie: over.cookie ?? null, body: { code, name: 'Phone' } });
};
const localCode = () => new URL(bench.app.newLink()).hash.replace('#code=', '');

describe('Host and Origin', () => {
  it.each([`127.0.0.1:4317`, 'localhost:4317', 'evil.example', `${LOCAL_HOST_NAME}.evil.example`, `x.${LOCAL_HOST_NAME}`])('refuses the host %s everywhere', async host => {
    for (const url of ['/healthz', '/api/auth/me', '/', '/pair']) {
      const answer = await send(port, { path: url, host, cookie: bench.browser.token });
      expect(answer.status).toBe(403);
      expect(answer.json.error.code).toBe('forbidden');
    }
  });

  it('refuses a request that changes something without the right Origin', async () => {
    const change = { method: 'PATCH', path: '/api/settings', cookie: bench.browser.token, body: { keepAwake: true } };
    for (const origin of [null, 'null', 'http://evil.example', `http://${LOCAL_HOST_NAME}:1`, `https://${LOCAL_HOST_NAME}:${port}`]) {
      expect((await send(port, { ...change, origin })).status).toBe(403);
    }
    expect((await send(port, { ...change, origin: `http://${LOCAL_HOST_NAME}:${port}` })).status).toBe(200);
  });

  it('refuses a read that another website started, and allows one without Origin', async () => {
    const read = { path: '/api/projects', cookie: bench.browser.token };
    expect((await send(port, { ...read, origin: 'http://evil.example' })).status).toBe(403);
    expect((await send(port, read)).status).toBe(200);
  });

  it('refuses a body that is not JSON', async () => {
    const answer = await send(port, {
      method: 'PATCH',
      path: '/api/settings',
      cookie: bench.browser.token,
      origin: `http://${LOCAL_HOST_NAME}:${port}`,
      body: '{"keepAwake":true}',
      headers: { 'content-type': 'text/plain' },
    });
    expect(answer).toMatchObject({ status: 400, json: { error: { code: 'invalid' } } });
  });

  it('works through a proxy on another port that keeps the Host, as Vite does', async () => {
    const proxy = http.createServer((request, response) => {
      request.pipe(
        http.request({ host: '127.0.0.1', port, method: request.method, path: request.url, headers: request.headers }, answer => {
          response.writeHead(answer.statusCode ?? 500, answer.headers);
          answer.pipe(response);
        }),
      );
    });
    await new Promise<void>(done => proxy.listen(0, '127.0.0.1', done));
    const { port: devPort } = proxy.address() as { port: number };
    const page = browserOn(devPort, bench.browser.token, undefined, undefined, port);
    await expect(page.call('updateSettings', { body: { keepAwake: true } })).resolves.toMatchObject({ general: { keepAwake: true } });
    proxy.closeAllConnections();
    proxy.close();
  });
});

describe('sockets', () => {
  it.each([
    ['another origin', { origin: 'http://evil.example' }, 403],
    ['no origin', { origin: null }, 403],
    ['another host', { host: 'localhost:1' }, 403],
    ['no cookie', { cookie: null }, 401],
    ['a made-up cookie', { cookie: 'orc_d_nothing' }, 401],
  ])('refuses one with %s', async (_, headers, status) => {
    await expect(bench.browser.open(0, bench.app.store.epoch, headers)).rejects.toThrow(String(status));
  });
});

describe('devices', () => {
  it('sets a cookie that page scripts and other sites cannot use, and never names the token elsewhere', async () => {
    const answer = await exchange(localCode());
    expect(answer.status).toBe(200);
    const token = cookieIn(answer) as string;
    const cookie = answer.headers['set-cookie']?.[0] as string;
    expect(cookie).toMatch(/; Max-Age=34560000/);
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=Strict/);
    expect(cookie).not.toMatch(/Secure|Domain/);
    expect(answer.json.device.kind).toBe('local');
    expect(answer.text).not.toContain(token);
    expect(JSON.stringify(bench.events())).not.toContain(token);
    expect(JSON.stringify(bench.app.store.read.devices())).not.toContain(token);
  });

  it('refuses a code that was used, replaced, made up or is too old', async () => {
    const code = localCode();
    expect((await exchange(code)).status).toBe(200);
    expect(await exchange(code)).toMatchObject({ status: 409, json: { error: { code: 'expired' } } });

    const replaced = localCode();
    const old = localCode();
    expect((await exchange(replaced)).json.error.code).toBe('expired');
    offset = ONE_TIME_CODE_TTL_MS + 1;
    expect((await exchange(old)).json.error.code).toBe('expired');
    expect((await exchange('A'.repeat(43))).json.error.code).toBe('expired');
    offset = 0;
  });

  it('keeps the same device when a paired browser opens a new link', async () => {
    const before = bench.app.store.read.devices().length;
    const answer = await exchange(localCode(), { cookie: bench.browser.token });
    expect(cookieIn(answer)).toBe(bench.browser.token);
    expect(bench.app.store.read.devices()).toHaveLength(before);
  });

  it('signs the calling device out and clears its cookie', async () => {
    const other = await pairLocal(bench.app);
    const answer = await other.ask('signOut');
    expect(answer.headers['set-cookie']?.[0]).toMatch(new RegExp(`^${deviceCookie(port)}=;`));
    expect((await other.ask('me')).json.error.code).toBe('unauthorized');
  });
});

describe('the route table', () => {
  const inputs = (name: RouteName) => {
    const { params } = routes[name] as { params?: { shape: object } };
    return params ? { params: Object.fromEntries(Object.keys(params.shape).map(key => [key, key === 'name' ? 'lead' : 'nothing'])) } : {};
  };

  it.each(Object.keys(routes) as RouteName[])('%s is there and needs a paired device unless it is public', async name => {
    const { method, access } = routes[name];
    const url = buildUrl(name, inputs(name) as never);
    const host = `${LOCAL_HOST_NAME}:${port}`;
    const answer = await send(port, { method, path: url, host, origin: `http://${host}`, ...(method !== 'GET' && { body: {} }) });
    if (access === 'public') expect(answer.status).not.toBe(404);
    else expect(answer).toMatchObject({ status: 401, json: { error: { code: 'unauthorized' } } });
  });

  it('lets nobody link a computer before the owner has turned that on', async () => {
    expect((await bench.browser.call('getSettings')).machine.link).toBe(false);
    expect((await bench.browser.call('linkState')).link.state).toBe('off');
    for (const name of ['createLinkPairing', 'findMachines'] as const) {
      expect((await bench.browser.ask(name)).json.error.code, name).toBe('rule_broken');
    }
    expect((await bench.browser.ask('updateMachineSettings', { body: { link: true } })).json.error.code).toBe('invalid');
    expect((await bench.browser.call('getSettings')).machine.link).toBe(false);
  });

  it('checks params, query and body in one place', async () => {
    const host = `${LOCAL_HOST_NAME}:${port}`;
    const raw = (method: string, url: string, body?: unknown) =>
      send(port, { method, path: url, origin: `http://${host}`, cookie: bench.browser.token, body });
    for (const answer of [
      await raw('GET', '/api/projects/not%20an%20id'),
      await raw('GET', `/api/sessions/x/timeline?limit=0`),
      await raw('PATCH', '/api/settings', { keepAwke: true }),
      await raw('PATCH', '/api/settings', {}),
      await raw('PATCH', '/api/settings', '{broken'),
      await raw('PATCH', '/api/settings'),
    ]) {
      expect(answer).toMatchObject({ status: 400, json: { error: { code: 'invalid' } } });
    }
    expect(await raw('GET', '/api/nothing')).toMatchObject({ status: 404, json: { error: { code: 'not_found' } } });
  });
});

describe('the agents\' route', () => {
  const list = { method: 'POST', path: '/mcp', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { accept: 'application/json, text/event-stream' } };

  it('refuses browsers, other names, device cookies and unknown tokens', async () => {
    const own = `127.0.0.1:${port}`;
    expect((await send(port, { ...list, host: `${LOCAL_HOST_NAME}:${port}` })).status).toBe(403);
    expect((await send(port, { ...list, host: PHONE })).status).toBe(403);
    expect((await send(port, { ...list, host: own, origin: `http://${own}` })).status).toBe(403);
    expect((await send(port, { ...list, host: own, cookie: bench.browser.token })).status).toBe(401);
    const headers = { ...list.headers, authorization: `Bearer ${bench.browser.token}` };
    expect((await send(port, { ...list, host: own, headers })).status).toBe(401);
  });
});

describe('the web app', () => {
  it('says when it is not built, then serves it with a strict policy', async () => {
    expect(await send(port, { path: '/' })).toMatchObject({ status: 503 });
    const dist = path.join(bench.dir, 'dist');
    mkdirSync(path.join(dist, 'assets'), { recursive: true });
    writeFileSync(path.join(dist, 'index.html'), '<title>App</title>');
    writeFileSync(path.join(dist, 'assets', 'index-abc.js'), 'let a;');
    writeFileSync(path.join(bench.dir, 'secret.txt'), 'secret');

    for (const url of ['/', '/pair', '/projects/abc?x=1']) {
      const answer = await send(port, { path: url });
      expect(answer).toMatchObject({ status: 200, text: '<title>App</title>' });
      expect(answer.headers['content-type']).toContain('text/html');
      expect(answer.headers['cache-control']).toBe('no-cache');
    }
    const { headers } = await send(port, { path: '/' });
    expect(headers['content-security-policy']).toContain("default-src 'none'; script-src 'self'; style-src 'self'");
    expect(headers['content-security-policy']).toContain(`connect-src 'self' ws://${LOCAL_HOST_NAME}:${port}`);
    expect(headers['content-security-policy']).not.toContain('unsafe');
    expect(headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });

    const script = await send(port, { path: '/assets/index-abc.js' });
    expect(script.headers['cache-control']).toContain('immutable');
    expect(script.headers['content-type']).toContain('javascript');
    for (const url of ['/assets/index-old.js', '/favicon.ico', '/api', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/%00', '/%zz']) {
      const answer = await send(port, { path: url });
      expect(answer.text).not.toContain('secret');
      expect([400, 404]).toContain(answer.status);
    }
  });
});
