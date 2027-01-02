/** A whole daemon on a temporary folder with simulated agents, and a browser's view of it. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  buildUrl,
  deviceCookie,
  LEAD_ROLE,
  LOCAL_HOST_NAME,
  routes,
  type EventType,
  type Id,
  type Platform,
  type RouteInput,
  type RouteName,
  type RouteResponse,
  type ServerFrame,
  type StoredEvent,
} from '@orc/contracts';
import { createPlatform } from '@orc/platform';
import { createFakeProvider, type FakeProvider, type FakeProviderOptions, type FakeScript } from '@orc/provider-fake';
import type WebSocket from 'ws';
import { startApp, type App, type Overrides } from '../app.ts';
import { createCommandChecks } from '../turns/danger.ts';
import { runGit } from './git.ts';

// `ws` belongs to the socket plugin. Unlike Node's own client it can send any Host and Origin.
const near = createRequire(createRequire(import.meta.url).resolve('@fastify/websocket'));
const Socket = near('ws') as typeof WebSocket;

export const GB = 1024 ** 3;

/** The real one, except for what depends on this machine or touches more than the temp folder. */
export const testPlatform = (dataDir: string): Platform => ({
  ...createPlatform({ dataDir }),
  resources: async () => ({ cpuPct: 5, ramTotal: 32 * GB, ramFree: 16 * GB, ramOurs: 0, diskFree: 500 * GB, diskTotal: 1000 * GB }),
  processor: async () => ({ name: 'Test processor', cores: 8 }),
  privateDir: async folder => void mkdirSync(folder, { recursive: true }),
  keepAwake: () => () => {},
  // The shell of whoever runs the tests.
  followShell: async () => {},
  computerName: async () => 'Test computer',
  openUrl: async () => {},
  findEditors: () => [],
  openFolder: async () => {},
});

export interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

export interface RawRequest {
  method?: string;
  path: string;
  host?: string | null;
  origin?: string | null;
  cookie?: string | null;
  /** The daemon's port, when a proxy stands in between. */
  cookiePort?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Sends exactly these headers, unlike fetch. */
export const send = (port: number, { method = 'GET', path: url, host, origin, cookie, cookiePort = port, body, headers = {} }: RawRequest): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: url,
        agent: false,
        timeout: 30_000,
        headers: {
          host: host ?? `${LOCAL_HOST_NAME}:${port}`,
          ...(origin && { origin }),
          ...(cookie && { cookie: `${deviceCookie(cookiePort)}=${cookie}` }),
          ...(text !== null && { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }),
          ...headers,
        },
      },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => {
          const whole = Buffer.concat(chunks).toString();
          let json: unknown;
          try {
            json = JSON.parse(whole);
          } catch {}
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text: whole, json });
        });
      },
    );
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('No answer within 30 s')));
    if (text !== null) request.write(text);
    request.end();
  });

export const cookieIn = (answer: Answer): string | null =>
  /^orc_device_\d+=([^;]*)/.exec(answer.headers['set-cookie']?.[0] ?? '')?.[1] || null;

export const waitFor = async <T>(what: string, read: () => T | null | undefined | false, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}`);
    await sleep(5);
  }
};

export interface Page {
  frames: ServerFrame[];
  events(): StoredEvent[];
  closed: Promise<number>;
  isClosed(): boolean;
  close(): void;
  raw: WebSocket;
}

export interface Browser {
  token: string;
  call<N extends RouteName>(name: N, input?: RouteInput<N>): Promise<RouteResponse<N>>;
  /** The whole answer, for refusals. */
  ask<N extends RouteName>(name: N, input?: RouteInput<N>): Promise<Answer>;
  open(after: number, epoch: string, headers?: { host?: string; origin?: string | null; cookie?: string | null }): Promise<Page>;
}

export const browserOn = (port: number, token: string, host = `${LOCAL_HOST_NAME}:${port}`, scheme = 'http', cookiePort = port): Browser => {
  const origin = `${scheme}://${host}`;
  const ask: Browser['ask'] = (name, input) => {
    const { body, ...address } = (input ?? {}) as { body?: unknown };
    const { method } = routes[name];
    return send(port, { method, path: buildUrl(name, address as never), host, origin: method === 'GET' ? null : origin, cookie: token, cookiePort, body });
  };
  return {
    token,
    ask,
    call: async (name, input) => {
      const answer = await ask(name, input);
      if (answer.status !== 200) throw new Error(`${name}: ${answer.status} ${answer.text}`);
      return answer.json;
    },
    open: (after, epoch, headers = {}) =>
      new Promise((resolve, reject) => {
        const { host: h = host, origin: o = origin, cookie = token } = headers;
        const socket = new Socket(`ws://127.0.0.1:${port}/api/events?after=${after}&epoch=${epoch}`, {
          headers: { host: h, ...(o && { origin: o }), ...(cookie && { cookie: `${deviceCookie(cookiePort)}=${cookie}` }) },
        });
        let over = false;
        const frames: ServerFrame[] = [];
        const page: Page = {
          frames,
          events: () => frames.flatMap(frame => (frame.t === 'event' ? [frame.event] : [])),
          closed: new Promise(done => socket.on('close', code => ((over = true), done(code)))),
          isClosed: () => over,
          close: () => socket.terminate(),
          raw: socket,
        };
        socket.on('message', data => frames.push(JSON.parse(String(data))));
        socket.on('open', () => resolve(page));
        socket.on('error', reject);
      }),
  };
};

/** Redeems the link that the PC would open. */
export const pairLocal = async (app: Pick<App, 'port' | 'newLink'>): Promise<Browser> => {
  const code = new URL(app.newLink()).hash.replace('#code=', '');
  const host = `${LOCAL_HOST_NAME}:${app.port}`;
  const answer = await send(app.port, { method: 'POST', path: '/api/auth/exchange', origin: `http://${host}`, body: { code, name: 'Test PC' } });
  const token = cookieIn(answer);
  if (!token) throw new Error(`Pairing failed: ${answer.text}`);
  return browserOn(app.port, token);
};

export interface Bench {
  dir: string;
  repo: string;
  app: App;
  browser: Browser;
  fakes: { claude: FakeProvider; codex: FakeProvider };
  projectId: Id;
  accountId: Id;
  events(type?: EventType): StoredEvent[];
  say(body: string, mode?: 'now' | 'queue' | 'interrupt', idempotencyKey?: string): ReturnType<typeof browserSay>;
  /** The lead's open session. */
  sessionId(): Id;
  /** Stops the daemon and starts it again on the same data. */
  dataDir: string;
  restart(): Promise<void>;
  stop(): Promise<void>;
}
const browserSay = (browser: Browser, projectId: Id, body: string, mode: 'now' | 'queue' | 'interrupt', idempotencyKey: string) =>
  browser.call('sendMessage', { params: { id: projectId }, body: { idempotencyKey, to: 'lead', body, mode } });

/** Ready repositories by their files, to copy: making one takes several Git programs, a copy none. */
const templates = new Map<string, Promise<string>>();

const makeTemplate = async (platform: Platform, files: Record<string, string>): Promise<string> => {
  const folder = mkdtempSync(path.join(process.env.ORC_TEST_FOLDER ?? tmpdir(), 'orc-template-'));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), text);
  }
  await runGit(platform, folder, 'init', '--quiet', '-b', 'main');
  await runGit(platform, folder, 'add', '--all');
  await runGit(platform, folder, 'commit', '--quiet', '-m', 'First');
  return folder;
};

export const makeRepo = async (platform: Platform, folder: string, files: Record<string, string> = { 'README.md': '# Test\n' }): Promise<void> => {
  const key = JSON.stringify(files);
  let template = templates.get(key);
  if (!template) templates.set(key, (template = makeTemplate(platform, files)));
  await cp(await template, folder, { recursive: true });
};

let keys = 0;
export const newKey = (): string => `key-${process.pid}-${++keys}-padding`;

/** One project whose lead is bound to one signed-in Claude account, which was never checked. */
export const startBench = async (scripts: FakeScript[], options: { overrides?: Omit<Overrides, 'platform'>; platform?: Partial<Platform>; delayScale?: number; fake?: Partial<FakeProviderOptions> } = {}): Promise<Bench> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orc-daemon-'));
  const repo = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  const platform: Platform = { ...testPlatform(dataDir), ...options.platform };
  await makeRepo(platform, repo);
  const { delayScale = 1 } = options;
  const make = (provider: 'claude' | 'codex') => createFakeProvider({ provider, scripts, delayScale, ...createCommandChecks({ platform, dataDir }), signedInByDefault: true, ...options.fake });

  const bench = {} as Bench;
  const start = async () => {
    bench.fakes = { claude: make('claude'), codex: make('codex') };
    bench.app = await startApp(
      { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: path.join(dir, 'dist') },
      { platform, providers: () => bench.fakes, log: (level, message, data) => void (level === 'error' && console.error(message, data)), ...options.overrides },
    );
    bench.browser = await pairLocal(bench.app);
  };
  await start();
  const accountId = 'acc-claude';
  bench.app.store.tx(w => {
    const now = Date.now();
    w.createAccount({ id: accountId, alias: 'Claude', provider: 'claude', auth: 'subscription', homeDir: path.join(dir, 'home'), sandbox: 'not_applicable', createdAt: now });
    w.updateAccount(accountId, { status: 'ready', identity: 'a@example.com' });
  });
  const { id: projectId } = await bench.browser.call('addProject', { body: { rootPath: repo } });
  await bench.browser.call('saveRole', {
    params: { id: projectId, name: LEAD_ROLE },
    body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId, rank: 0, model: null }] },
  });

  return Object.assign(bench, {
    dir,
    repo,
    projectId,
    accountId,
    events: (type?: EventType) => bench.app.store.read.events(0, 100_000).filter(event => !type || event.type === type),
    say: (body: string, mode: 'queue' | 'interrupt' = 'queue', key = newKey()) => browserSay(bench.browser, projectId, body, mode, key),
    sessionId: () => {
      const session = bench.app.store.read.openLeadSession(projectId);
      if (!session) throw new Error('The lead has no session');
      return session.id;
    },
    dataDir,
    restart: async () => {
      await bench.app.stop();
      await start();
    },
    stop: async () => {
      await bench.app.stop();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  });
};
