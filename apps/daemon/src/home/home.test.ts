import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deviceCookie, HOME_CERTIFICATE_PATH, LOCAL_HOST_NAME, MCP_PATH, routes, TYPED_CODE_TTL_MS, type HomeNetwork, type RouteName } from '@orc/contracts';
import type WebSocket from 'ws';
import { browserOn, send, startBench, type Answer, type Bench } from '../testing/bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 90_000 });

const near = createRequire(createRequire(import.meta.url).resolve('@fastify/websocket'));
const Socket = near('ws') as typeof WebSocket;

const NAME = 'test-pc.local';
let bench: Bench;
let offset = 0;
/** Stands in for the home network, so that nothing here can be reached from a real one. */
let network = [{ address: '127.0.0.1', netmask: '255.0.0.0' }];
let ca: string;
let state: HomeNetwork;

const turnOn = async () => {
  state = await bench.browser.call('turnOnHomeNetwork');
  const file = await fetchCertificate();
  ca = new X509Certificate(file).toString();
  return state;
};
const fetchCertificate = () =>
  new Promise<Buffer>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: bench.app.port, path: HOME_CERTIFICATE_PATH, headers: { host: `${LOCAL_HOST_NAME}:${bench.app.port}` } }, async response => {
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk);
      resolve(Buffer.concat(chunks));
    }).on('error', reject);
  });

/** Like the browser of another PC that trusts the certificate. */
const ask = ({ method = 'GET', path, token, body, host = `${NAME}:${state.port}`, origin, headers }: { method?: string; path: string; token?: string; body?: unknown; host?: string; origin?: string | null; headers?: Record<string, string> }) =>
  new Promise<Answer>((resolve, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    const request = https.request(
      {
        host: '127.0.0.1',
        port: state.port,
        servername: NAME,
        ca,
        agent: false,
        method,
        path,
        headers: {
          host,
          ...(origin !== null && method !== 'GET' && { origin: origin ?? `https://${host}` }),
          ...(token && { cookie: `${deviceCookie(state.port)}=${token}` }),
          ...(text !== null && { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }),
          ...headers,
        },
      },
      async response => {
        const chunks: Buffer[] = [];
        for await (const chunk of response) chunks.push(chunk);
        const whole = Buffer.concat(chunks).toString();
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text: whole, json: response.headers['content-type']?.includes('json') ? JSON.parse(whole) : undefined });
      },
    );
    request.on('error', reject);
    request.end(text ?? undefined);
  });
const exchange = (code: string) => ask({ method: 'POST', path: '/api/auth/exchange', body: { code, name: 'Laptop' } });
const pair = async (): Promise<string> => {
  const { code } = await bench.browser.call('createHomePairing');
  const answer = await exchange(code);
  const cookie = answer.headers['set-cookie']?.[0] ?? '';
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/Secure/);
  return /=([^;]+)/.exec(cookie)![1]!;
};

beforeAll(async () => {
  bench = await startBench([], { overrides: { clock: () => Date.now() + offset, home: { bind: '127.0.0.1', addresses: () => network, name: NAME } } });
});
afterAll(() => bench?.stop());

it('is closed until the owner turns it on, and hands out no code', async () => {
  expect(await bench.browser.call('homeNetwork')).toMatchObject({ state: 'off', addresses: [], certificate: null });
  expect((await bench.browser.ask('createHomePairing')).json.error.code).toBe('rule_broken');
  expect((await bench.browser.ask('updateMachineSettings', { body: { homeNetwork: true } })).json.error.code).toBe('invalid');
  expect((await send(bench.app.port, { path: HOME_CERTIFICATE_PATH })).status).toBe(404);
});

describe('turned on', () => {
  let laptop: string;
  beforeAll(async () => {
    await turnOn();
    laptop = await pair();
  });

  it('names the addresses, the best first, and the fingerprint that belongs to the file', () => {
    expect(state).toMatchObject({ state: 'on', addresses: [`https://${NAME}:${state.port}`, `https://127.0.0.1:${state.port}`], uncovered: [] });
    expect(state.certificate?.sha1).toBe(new X509Certificate(ca).fingerprint);
  });

  it('lets a paired PC work, with the rights of a phone', async () => {
    expect((await ask({ path: '/api/auth/me', token: laptop })).json).toMatchObject({ local: false, device: { name: 'Laptop', kind: 'remote' } });
    expect((await ask({ path: '/api/projects', token: laptop })).json.projects).toHaveLength(1);
    const names = (Object.keys(routes) as RouteName[]).filter(name => routes[name].access === 'local');
    expect(names).toEqual(expect.arrayContaining(['turnOnHomeNetwork', 'turnOffHomeNetwork', 'renewHomeCertificate', 'createHomePairing']));
    for (const name of names) {
      const { method, path } = routes[name];
      expect((await ask({ method, path: path.replace(/:\w+/g, 'x'), token: laptop, body: method === 'GET' ? undefined : {} })).status, name).toBe(403);
    }
  });

  it('refuses strangers, other names, other websites and the cookie of the PC', async () => {
    const me = '/api/auth/me';
    expect((await ask({ path: me })).status).toBe(401);
    expect((await ask({ path: me, token: bench.browser.token })).status).toBe(401);
    for (const host of [`${LOCAL_HOST_NAME}:${state.port}`, `localhost:${state.port}`, 'evil.example', NAME]) {
      expect((await ask({ path: me, token: laptop, host })).status, host).toBe(403);
    }
    for (const origin of [null, 'https://evil.example', `http://${NAME}:${state.port}`]) {
      expect((await ask({ method: 'POST', path: '/api/auth/sign-out', token: laptop, origin })).status, String(origin)).toBe(403);
    }
    // The PC's door doesn't answer to this name.
    expect((await browserOn(bench.app.port, laptop, `${NAME}:${state.port}`, 'https').ask('me')).status).toBe(403);
    expect((await ask({ path: me, token: laptop })).status).toBe(200);
  });

  it('answers nothing without encryption, and has nothing for agents', async () => {
    const plain = new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: state.port, headers: { host: `${NAME}:${state.port}` } }, resolve).on('error', reject));
    await expect(plain).rejects.toThrow();
    expect([403, 404]).toContain((await ask({ method: 'POST', path: MCP_PATH, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status);
  });

  it('takes a code once, in time, and only at its own door', async () => {
    const { code } = await bench.browser.call('createHomePairing');
    const atThePc = await send(bench.app.port, { method: 'POST', path: '/api/auth/exchange', origin: `http://${LOCAL_HOST_NAME}:${bench.app.port}`, body: { code, name: 'x' } });
    expect(atThePc.json.error.code).toBe('expired');
    expect((await exchange(new URL(bench.app.newLink()).hash.replace('#code=', ''))).json.error.code).toBe('expired');
    expect((await exchange(code)).status).toBe(200);
    expect((await exchange(code)).json.error.code).toBe('expired');

    const late = await bench.browser.call('createHomePairing');
    offset += TYPED_CODE_TTL_MS;
    expect((await exchange(late.code)).json.error.code).toBe('expired');
  });

  it('stops somebody who guesses', async () => {
    offset += 60_000;
    const { code } = await bench.browser.call('createHomePairing');
    for (let i = 0; i < 10; i++) expect((await exchange('AAAA-AAAA')).json.error.code).toBe('expired');
    expect((await exchange(code)).json.error.code).toBe('too_many_requests');
    offset += 60_000;
  });

  it('takes no large body from somebody who is not paired', async () => {
    expect((await ask({ method: 'POST', path: '/api/auth/exchange', body: { code: 'AAAA-AAAA', name: 'x'.repeat(5000) } })).status).toBe(400);
  });

  it('cuts off a visitor from outside the home network', async () => {
    const before = network;
    network = [{ address: '192.168.1.20', netmask: '255.255.255.0' }];
    try {
      await expect(ask({ path: '/healthz' })).rejects.toThrow();
    } finally {
      network = before;
    }
  });

  it('says which number the certificate does not know, and helps with a new one', async () => {
    const before = state.certificate?.sha1;
    network = [...network, { address: '127.0.0.2', netmask: '255.0.0.0' }];
    expect(await bench.browser.call('homeNetwork')).toMatchObject({ state: 'on', uncovered: ['127.0.0.2'] });

    state = await bench.browser.call('renewHomeCertificate');
    ca = new X509Certificate(await fetchCertificate()).toString();
    expect(state).toMatchObject({ state: 'on', uncovered: [], addresses: expect.arrayContaining([`https://127.0.0.2:${state.port}`]) });
    expect(state.certificate?.sha1).not.toBe(before);
    network = network.slice(0, 1);
    expect((await bench.browser.call('homeNetwork')).addresses).toHaveLength(2);
  });

  it('turns off at once, even while somebody holds a connection without ever saying hello', async () => {
    const silent = net.connect(state.port, '127.0.0.1');
    silent.on('error', () => {});
    await new Promise(done => silent.once('connect', done));
    const closed = new Promise(done => silent.once('close', done));
    const before = Date.now();
    await bench.browser.call('turnOffHomeNetwork');
    await closed;
    expect(Date.now() - before).toBeLessThan(8000);
    await turnOn();
  });

  it('stops saying that it works once the certificate has expired, and leaves a new one to the owner', async () => {
    const { certificate } = state;
    const before = offset;
    offset += certificate!.expiresAt - Date.now();
    try {
      expect(await bench.browser.call('homeNetwork')).toMatchObject({ state: 'needs_certificate', addresses: [], certificate });
      expect((await bench.browser.ask('createHomePairing')).json.error.code).toBe('rule_broken');
      await bench.browser.call('turnOffHomeNetwork');
      expect(await bench.browser.call('turnOnHomeNetwork')).toMatchObject({ state: 'needs_certificate', certificate });
    } finally {
      offset = before;
    }
    await turnOn();
  });

  it('cuts off open pages when it is turned off, and keeps the certificate', async () => {
    const token = await pair();
    const socket = new Socket(`wss://127.0.0.1:${state.port}/api/events?after=0&epoch=${bench.app.store.epoch}`, {
      ...({ servername: NAME } as object),
      ca,
      headers: { host: `${NAME}:${state.port}`, origin: `https://${NAME}:${state.port}`, cookie: `${deviceCookie(state.port)}=${token}` },
    });
    await new Promise((resolve, reject) => socket.on('message', resolve).on('error', reject));
    const closed = new Promise(done => socket.on('close', done));
    const before = state.certificate;

    expect(await bench.browser.call('turnOffHomeNetwork')).toMatchObject({ state: 'off', addresses: [], certificate: before });
    await closed;
    await expect(ask({ path: '/healthz' })).rejects.toThrow('ECONNREFUSED');
    expect((await turnOn()).certificate).toEqual(before);
    expect((await ask({ path: '/api/auth/me', token })).status).toBe(200);
  });
});

describe('a certificate file that is damaged', () => {
  let other: Bench;
  afterAll(() => other?.stop());

  it('is never replaced behind the back of the owner', async () => {
    other = await startBench([], { overrides: { home: { bind: '127.0.0.1', addresses: () => network, name: NAME } } });
    const file = path.join(other.dataDir, 'home-network.json');
    const first = await other.browser.call('turnOnHomeNetwork');
    const { cert } = JSON.parse(readFileSync(file, 'utf8')) as { cert: string };
    const foreign = JSON.parse(readFileSync(path.join(bench.dataDir, 'home-network.json'), 'utf8')) as { key: string };
    const damaged = JSON.stringify({ cert, key: foreign.key });
    writeFileSync(file, damaged);
    await other.restart();

    expect(await other.browser.call('homeNetwork')).toMatchObject({ state: 'needs_certificate', addresses: [], certificate: null });
    expect(readFileSync(file, 'utf8')).toBe(damaged);
    const renewed = await other.browser.call('renewHomeCertificate');
    expect(renewed).toMatchObject({ state: 'on' });
    expect(renewed.certificate?.sha1).not.toBe(first.certificate?.sha1);
  });
});
