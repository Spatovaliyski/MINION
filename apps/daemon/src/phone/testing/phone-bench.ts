/** The parts of the daemon that phones touch, with both listeners and a stand-in for Tailscale. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEVICE_COOKIE_MAX_AGE_SEC, deviceCookie, LOCAL_HOST_NAME, type PhoneAccess, type Platform, type Store } from '@orc/contracts';
import { openStore } from '@orc/db';
import type WebSocket from 'ws';
import { createDevices } from '../../access/devices.ts';
import { createPictures } from '../../pictures/pictures.ts';
import { createVideos } from '../../pictures/videos.ts';
import type { Core } from '../../core.ts';
import { createEventHub } from '../../http/events.ts';
import { mergeHandlers, type Handlers } from '../../http/routes.ts';
import { createServer } from '../../http/server.ts';
import { browserOn, cookieIn, send, testPlatform, type Answer, type Browser } from '../../testing/bench.ts';
import { createPhone, type Phone, type PhoneOptions } from '../phone.ts';
import { HOST, startFakeTailscale, type FakeTailscale } from './fake-tailscale.ts';

const near = createRequire(createRequire(import.meta.url).resolve('@fastify/websocket'));
const Socket = near('ws') as typeof WebSocket;

/** The daemon needs a port that stays the same, so 0 won't do. */
export const freePort = async (): Promise<number> => {
  const server = net.createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise(done => server.close(done));
  return port;
};

export interface Outside {
  method?: string;
  path: string;
  cookie?: string | null;
  origin?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface PhoneBench {
  dir: string;
  store: Store;
  tailscale: FakeTailscale;
  phone: Phone;
  /** The PC's own browser. */
  pc: Browser;
  /** A new code for a browser on this PC. */
  localCode(): string;
  mainPort: number;
  remotePort: number;
  access(): Promise<PhoneAccess>;
  turnOn(): Promise<PhoneAccess>;
  turnOff(): Promise<PhoneAccess>;
  /** A request from a phone, through the public address. */
  fromOutside(request: Outside): Promise<Answer>;
  /** Redeems a new code through the public address and returns the phone's token. */
  pair(): Promise<string>;
  socketFromOutside(token: string): Promise<{ closed: Promise<number>; frames: string[] }>;
  /** Ends the daemon without giving it a chance to clean up, then starts it again. */
  crash(over?: Over): Promise<void>;
  /** Ends it properly. */
  quit(): Promise<void>;
  start(over?: Over): Promise<void>;
  dispose(): Promise<void>;
}
interface Over extends PhoneOptions {
  remotePort?: number;
  /** Shortens the wait for a command that doesn't answer. */
  commandMs?: number;
}

export const startPhoneBench = async (first: Over = {}): Promise<PhoneBench> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orc-phone-'));
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir);
  const real = testPlatform(dataDir);
  const tailscale = await startFakeTailscale(dir, real);
  const bench = { dir, tailscale, remotePort: await freePort() } as PhoneBench;
  let end = async (): Promise<void> => {};

  const start = async (over: Over = {}): Promise<void> => {
    const { remotePort = bench.remotePort, commandMs = 10_000, ...options } = { ...first, ...over };
    bench.remotePort = remotePort;
    const exec: Platform['exec'] = (exe, args, rest) => tailscale.platform.exec(exe, args, { ...rest, timeoutMs: Math.min(rest.timeoutMs, commandMs) });
    const store = openStore(path.join(dataDir, 'minion.db'));
    const core: Core = {
      store,
      platform: { ...real, ...tailscale.platform, exec },
      clock: Date.now,
      newId: () => crypto.randomUUID(),
      log: () => {},
      dataDir,
    };
    const devices = createDevices(core);
    const events = createEventHub(core);
    const { createPairing, ...deviceHandlers } = devices.handlers;
    if (!createPairing) throw new Error('Devices no longer make codes');
    const handlers: Handlers = {};
    const build = (door: 'pc' | 'phone') => createServer({ door, core, devices, handlers, events, pictures: createPictures(core), videos: createVideos(core, [], () => null), terminals: { connect: socket => socket.close() }, webDist: path.join(dir, 'dist'), mcp: () => {} });
    const phone = createPhone({
      core,
      port: remotePort,
      buildServer: () => build('phone'),
      createPairing,
      options: { proofMs: 1900, lookEveryMs: 3_600_000, outside: { port: tailscale.port, ca: tailscale.authority }, networkId: () => 'home', ...options },
    });
    Object.assign(
      handlers,
      mergeHandlers(deviceHandlers, phone.handlers, {
        getSettings: () => store.read.settings(),
        health: () => ({ ok: true, version: 'test' }),
        updateMachineSettings: ({ body }) =>
          store.tx(w => {
            w.saveSettings({ machine: body });
            const settings = w.settings();
            w.emit({ type: 'settings.updated', payload: { settings }, projectId: null, at: Date.now() });
            return settings;
          }),
      }),
    );
    const main = await build('pc');
    await main.listen({ host: '127.0.0.1', port: 0 });
    const { port } = main.server.address() as AddressInfo;
    phone.start();

    const host = `${LOCAL_HOST_NAME}:${port}`;
    const answer = await send(port, { method: 'POST', path: '/api/auth/exchange', origin: `http://${host}`, body: { code: devices.newLocalCode(), name: 'PC' } });
    const pc = browserOn(port, cookieIn(answer) ?? '');
    Object.assign(bench, { store, phone, pc, mainPort: port, localCode: devices.newLocalCode });
    end = async () => {
      end = async () => {};
      await events.stop();
      await main.close();
      store.close();
    };
  };
  await start();

  const outside: https.RequestOptions = { host: '127.0.0.1', port: tailscale.port, servername: HOST, ca: tailscale.authority, agent: false };

  return Object.assign(bench, {
    access: () => bench.pc.call('phoneAccess'),
    turnOn: () => bench.pc.call('turnOnPhoneAccess'),
    turnOff: () => bench.pc.call('turnOffPhoneAccess'),
    fromOutside: ({ method = 'GET', path: url, cookie, origin, body, headers }: Outside) =>
      new Promise<Answer>((resolve, reject) => {
        const text = body === undefined ? null : JSON.stringify(body);
        const request = https.request(
          {
            ...outside,
            method,
            path: url,
            headers: {
              host: HOST,
              ...(method !== 'GET' && origin === undefined && { origin: `https://${HOST}` }),
              ...(origin && { origin }),
              ...(cookie && { cookie: `${deviceCookie(bench.remotePort)}=${cookie}` }),
              ...(text !== null && { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }),
              ...headers,
            },
          },
          async response => {
            const chunks: Buffer[] = [];
            for await (const chunk of response) chunks.push(chunk);
            const whole = Buffer.concat(chunks).toString();
            const json = response.headers['content-type']?.includes('json') ? JSON.parse(whole) : undefined;
            resolve({ status: response.statusCode ?? 0, headers: response.headers, text: whole, json });
          },
        );
        request.on('error', reject);
        request.end(text ?? undefined);
      }),
    pair: async () => {
      const { code } = await bench.pc.call('createPairing', { body: { host: HOST } });
      const answer = await bench.fromOutside({ method: 'POST', path: '/api/auth/exchange', body: { code, name: 'Phone' } });
      const token = cookieIn(answer);
      if (!token || !answer.headers['set-cookie']?.[0]?.includes(`Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}`)) throw new Error(`Pairing failed: ${answer.text}`);
      return token;
    },
    socketFromOutside: (token: string) =>
      new Promise<{ closed: Promise<number>; frames: string[] }>((resolve, reject) => {
        const socket = new Socket(`wss://127.0.0.1:${tailscale.port}/api/events?after=0&epoch=${bench.store.epoch}`, {
          ...outside,
          headers: { host: HOST, origin: `https://${HOST}`, cookie: `${deviceCookie(bench.remotePort)}=${token}` },
        });
        const frames: string[] = [];
        const closed = new Promise<number>(done => socket.on('close', code => done(code)));
        socket.on('message', data => frames.push(String(data)));
        socket.on('open', () => resolve({ closed, frames }));
        socket.on('error', reject);
      }),
    crash: async (over?: Over) => {
      // What a killed process leaves behind: its files, and the routes that Tailscale keeps.
      const routes = tailscale.state().config;
      const file = path.join(dataDir, 'phone-routes.json');
      const kept = readFileSync(file, 'utf8');
      await bench.phone.stop();
      await end();
      tailscale.set({ config: routes });
      writeFileSync(file, kept);
      await start(over);
    },
    quit: async () => {
      await bench.phone.stop();
      await end();
    },
    start,
    dispose: async () => {
      await bench.phone.stop();
      await end();
      await tailscale.stop();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  });
};
