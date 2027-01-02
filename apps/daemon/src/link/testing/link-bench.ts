/** Several daemons on one computer that can link with each other, and a raw client that plays by no rules. */
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tls, { type TLSSocket } from 'node:tls';
import { LINK_FRAME, LINK_PROTOCOL, type Id, type LinkMessage, type LinkPairing, type LinkState, type Log, type MachineView, type Platform } from '@orc/contracts';
import { createFakeProvider, type FakeProvider, type FakeScript } from '@orc/provider-fake';
import { startApp, type App } from '../../app.ts';
import { makeCertificate } from '../../home/certificate.ts';
import { pairLocal, testPlatform, waitFor, type Browser } from '../../testing/bench.ts';
import { createCommandChecks } from '../../turns/danger.ts';
import { frameOf } from '../frames.ts';
import { machineIdOf, pinOf } from '../identity.ts';
import type { LinkOptions } from '../link.ts';
import { VERSION } from '../../version.ts';
import { bindingOf, codeProofOf, commitmentOf, numberOf, proofOf, transcriptOf, type Exchange } from '../proofs.ts';

/** Stands in for the home network, so that nothing here can be reached from a real one. */
const LOOPBACK = [{ address: '127.0.0.1', netmask: '255.0.0.0' }];
/** Apart from that of a MINION that may run on this computer. */
const FIND_PORT = 43_000 + (process.pid % 2000);

export const QUICK = { pingMs: 200, silenceMs: 3000, retryMs: 50, maxRetryMs: 200, proofOfLifeMs: 600 };

export interface Computer {
  name: string;
  dataDir: string;
  app: App;
  browser: Browser;
  /** Everything it has logged. */
  log: string[];
  /** Added to its clock. */
  clock: { offset: number };
  /** What the agents that run on it do. The first that fits. Can be changed before a turn. */
  scripts: FakeScript[];
  /** Its agents. New ones after `restart`. */
  fakes: Record<'claude' | 'codex', FakeProvider>;
  options: LinkOptions;
  /** What Git says its version is, in place of the real one. */
  git: { version: string | null };
  /** Whether it keeps itself from sleeping because something runs. */
  isAwake(): boolean;
  /** The same, but only on mains power, because something could come. */
  isWaitingAwake(): boolean;
  /** Each newer version that it has heard of. */
  newer: string[];
  state(): Promise<LinkState>;
  /** The fingerprint is the id of a computer for the others. */
  id(): Promise<Id>;
  machine(other: Computer): Promise<MachineView>;
  pairing(): Promise<LinkPairing | null>;
  address(): Promise<string>;
  /** Until `restart`. */
  stop(): Promise<void>;
  restart(): Promise<void>;
}

const running: Computer[] = [];

export const startComputer = async (name: string, link: LinkOptions = {}, { isOn = true } = {}): Promise<Computer> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orc-link-'));
  const dataDir = path.join(dir, 'data');
  const log: string[] = [];
  const write: Log = (level, message, data) => void log.push(`${level} ${message} ${JSON.stringify(data ?? {})}`);
  const clock = { offset: 0 };
  const options: LinkOptions = {
    bind: '127.0.0.1',
    addresses: () => LOOPBACK,
    tailnet: async () => [],
    hasTailnetRange: () => false,
    networkName: null,
    name,
    // Temporary folders can lie in a hidden one of the real home folder.
    home: path.join(dir, 'home'),
    find: { port: FIND_PORT, bind: '127.0.0.1' },
    ...link,
    timing: { ...QUICK, ...link.timing },
  };
  let isStopped = false;
  const awake = { on: 0, mains: 0 };
  const keepAwake: Platform['keepAwake'] = ({ onlyOnMains = false } = {}) => {
    const kind = onlyOnMains ? 'mains' : 'on';
    awake[kind]++;
    return () => void awake[kind]--;
  };
  const newer: string[] = [];
  const scripts: FakeScript[] = [];
  const git: Computer['git'] = { version: null };
  const computer = { git, name, dataDir, log, clock, scripts, options, newer, isAwake: () => awake.on > 0, isWaitingAwake: () => awake.mains > 0 } as Computer;
  const start = async () => {
    const real = testPlatform(dataDir);
    const findProgram: Platform['findProgram'] = async (program, override) => {
      const found = await real.findProgram(program, override);
      return found && program === 'git' && git.version !== null ? { ...found, version: git.version } : found;
    };
    const platform = { ...real, keepAwake, findProgram };
    const fake = (provider: 'claude' | 'codex') => createFakeProvider({ provider, scripts, signedInByDefault: true, ...createCommandChecks({ platform, dataDir }) });
    computer.fakes = { claude: fake('claude'), codex: fake('codex') };
    computer.app = await startApp(
      { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: path.join(dir, 'dist') },
      { platform, providers: () => computer.fakes, log: write, clock: () => Date.now() + clock.offset, onNewer: version => void newer.push(version), link: options },
    );
    computer.browser = await pairLocal(computer.app);
  };
  const state = () => computer.browser.call('linkState');
  Object.assign(computer, {
    state,
    id: async () => (await state()).local!.fingerprint.slice(0, 32),
    machine: async (other: Computer) => {
      const id = await other.id();
      const found = (await state()).machines.find(machine => machine.id === id);
      if (!found) throw new Error(`${name} doesn't know ${other.name}`);
      return found;
    },
    pairing: async () => (await computer.browser.call('linkPairing')).pairing,
    address: async () => `127.0.0.1:${(await state()).local!.port}`,
    stop: async () => {
      // As outside of tests, where it never changes.
      const { link, local } = await state();
      // One that is closed names the real port of MINION.
      if (link.state !== 'off') options.port = local!.port;
      isStopped = true;
      await computer.app.stop();
    },
    restart: async () => {
      if (!isStopped) await computer.stop();
      isStopped = false;
      await start();
    },
  } satisfies Partial<Computer>);
  await start();
  if (isOn) await computer.browser.call('turnOnLink');
  running.push(computer);
  return computer;
};

export const stopComputers = async (): Promise<void> => {
  const all = running.splice(0);
  await Promise.all(all.map(({ app }) => app.stop()));
  await Promise.all(all.map(({ dataDir }) => rm(path.dirname(dataDir), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
};

/** What a computer knows of its tasks and has logged last, for a test that waited in vain. */
const storyOf = ({ name, app, log, fakes }: Computer): string[] => {
  try {
    const tasks = app.store.read.tasks({}).map(({ title, state, machineId, runEpoch, wait, lastError }) => `${name}: "${title}" ${state} ${machineId ?? 'here'} ${runEpoch} ${lastError ?? ''} ${wait.map(({ text }) => text).join(', ')}`);
    const jobs = app.store.read.openRemoteJobs({}).map(({ id, direction, kind, state, turnId, sentSeq, lastSeq }) => `${name}: job ${id} ${direction} ${kind} ${state} turn ${turnId} sent ${sentSeq} heard ${lastSeq}`);
    const agents = [...fakes.claude.turns, ...fakes.codex.turns].map(({ script, done, request }) => `${name}: agent "${script}" ${done?.outcome ?? 'at work'} ${request.cwd}`);
    return [...tasks, ...jobs, ...agents, ...log.slice(-6).map(line => `${name}: ${line}`)];
  } catch {
    return [`${name} is stopped`];
  }
};

export const eventually = async <T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> => {
  const end = Date.now() + 20_000;
  for (;;) {
    const value = await read().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error([`Waited for ${what}`, ...running.flatMap(storyOf)].join('\n'));
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

export const stepIs = <S extends string>(computer: Computer, state: S) =>
  eventually(`${computer.name} to be at "${state}"`, async () => {
    const pairing = await computer.pairing();
    return pairing?.step.state === state && (pairing.step as Extract<LinkPairing['step'], { state: S }>);
  });

/** As far as the numbers, where both owners have to look. */
export const introduce = async (shows: Computer, types: Computer): Promise<{ code: string; number: string }> => {
  const shown = await shows.browser.call('createLinkPairing');
  if (shown.step.state !== 'waiting') throw new Error('No code');
  const { code } = shown.step;
  await types.browser.call('joinLink', { body: { address: await shows.address(), code } });
  const [there] = await Promise.all([stepIs(shows, 'number'), stepIs(types, 'number')]);
  if (!('number' in there)) throw new Error('No number');
  return { code, number: there.number };
};

export const pair = async (shows: Computer, types: Computer): Promise<{ code: string; number: string }> => {
  const secrets = await introduce(shows, types);
  await types.browser.call('confirmLinkPairing', { body: { number: secrets.number } });
  await stepIs(shows, 'confirm');
  await shows.browser.call('confirmLinkPairing', { body: {} });
  await Promise.all([stepIs(shows, 'paired'), stepIs(types, 'paired')]);
  await connected(shows, types);
  return secrets;
};

export const isConnected = async (one: Computer, other: Computer) => (await one.machine(other)).state === 'connected' && (await other.machine(one)).state === 'connected';
export const connected = (one: Computer, other: Computer) => eventually(`${one.name} and ${other.name} to be connected`, () => isConnected(one, other));

/** One that is connected under the key of `key` and greets, as its computer would. */
export const greetAs = async (computer: Computer, key: Key, name: string, more: object = {}): Promise<Raw> => {
  const raw = await dialRaw(await computer.address(), key);
  raw.say(helloOf(name, more));
  return raw;
};

/** All that is stored on its disk, as text, with the files that are meant to hold a secret left out. */
export const everythingStored = ({ dataDir }: Computer, except: string[] = []): string =>
  readdirSync(dataDir, { recursive: true, encoding: 'utf8' })
    .filter(file => !except.includes(path.basename(file)) && statSync(path.join(dataDir, file)).isFile())
    .map(file => readFileSync(path.join(dataDir, file), 'latin1'))
    .join('\n');

export interface Key {
  key: string;
  cert: string;
  pin: string;
}
export const newKey = (): Key => {
  const made = makeCertificate(['x'], Date.now(), { isForLink: true });
  return { ...made, pin: pinOfCert(made.cert) };
};
const pinOfCert = (cert: string): string => pinOf(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' }));
/** What somebody has who copied the file. */
export const stolenKey = ({ dataDir }: Computer): Key => {
  const { key, cert } = JSON.parse(readFileSync(path.join(dataDir, 'link-identity.json'), 'utf8')) as Key;
  return { key, cert, pin: pinOfCert(cert) };
};

export interface Raw {
  socket: TLSSocket;
  /** All messages that came, in order. */
  heard: LinkMessage[];
  /** All bytes that came. */
  bytes(): number;
  isClosed(): boolean;
  closed: Promise<void>;
  say(message: object, bytes?: Uint8Array): void;
  /** Whether it answers a ping, as anybody does who is still there. */
  answers: boolean;
  write(bytes: Uint8Array): void;
  hears<N extends LinkMessage['t']>(name: N): Promise<LinkMessage<N>>;
  end(): void;
}

const readAll = (socket: TLSSocket, hear: (message: LinkMessage) => void, count: (length: number) => void): void => {
  let held = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    count(chunk.length);
    held = Buffer.concat([held, chunk]);
    while (held.length >= 5 && held.length >= 5 + held.readUInt32BE(0)) {
      const length = held.readUInt32BE(0);
      if (held[4] === LINK_FRAME.json) hear(JSON.parse(held.subarray(5, 5 + length).toString()) as LinkMessage);
      held = held.subarray(5 + length);
    }
  });
};
export const rawOf = (socket: TLSSocket): Raw => {
  const heard: LinkMessage[] = [];
  let total = 0;
  let isClosed = socket.destroyed;
  const closed = new Promise<void>(resolve => {
    if (isClosed) resolve();
    socket.once('close', () => {
      isClosed = true;
      resolve();
    });
  });
  socket.on('error', () => {});
  const write = (bytes: Uint8Array) => void (isClosed || socket.write(bytes));
  const raw: Raw = {
    socket,
    answers: true,
    heard,
    bytes: () => total,
    isClosed: () => isClosed,
    closed,
    write,
    say: (message, bytes) => {
      write(frameOf(LINK_FRAME.json, Buffer.from(JSON.stringify({ v: LINK_PROTOCOL, ...message }))));
      if (bytes) write(frameOf(LINK_FRAME.binary, bytes));
    },
    hears: name => waitFor(`"${name}"`, () => heard.find((message): message is Extract<LinkMessage, { t: typeof name }> => message.t === name), 10_000) as never,
    end: () => void socket.destroy(),
  };
  const hear = (message: LinkMessage) => {
    if (message.t !== 'ping') return void heard.push(message);
    if (raw.answers) raw.say({ t: 'pong' });
  };
  readAll(socket, hear, length => (total += length));
  return raw;
};

/** Connects with any key, or without one. Resolves once the handshake is through on this side. */
export const dialRaw = (address: string, key: Key | null, options: tls.ConnectionOptions & { from?: string } = {}): Promise<Raw> =>
  new Promise((resolve, reject) => {
    const [host, port] = address.split(':');
    const { from, ...rest } = options;
    const raw = net.connect({ host: host!, port: Number(port), ...(from && { localAddress: from }) });
    raw.on('error', reject);
    raw.on('connect', () => {
      const socket = tls.connect({ socket: raw, rejectUnauthorized: false, minVersion: 'TLSv1.3', ...(key && { key: key.key, cert: key.cert }), ...rest });
      socket.on('error', reject);
      socket.on('secureConnect', () => resolve(rawOf(socket)));
    });
  });

export const helloOf = (name: string, more: object = {}) => ({ t: 'hello', version: VERSION, name, system: 'macos', addresses: [], instance: 'e'.repeat(32), ...more });

const NONCE = 'c'.repeat(64);
/** Types the code as far as both prove that they know it. What a program would do that isn't MINION, or stands between two. */
export const typeCode = async (raw: Raw, key: Key, code: string, name = 'Raw'): Promise<{ number: string; exchange: Exchange }> => {
  const about = { name, version: VERSION };
  const pinA = pinOf(raw.socket.getPeerX509Certificate()!.publicKey.export({ type: 'spki', format: 'der' }));
  const exchange = { binding: bindingOf(raw.socket), pinA, pinB: key.pin };
  raw.say({ t: 'pair.commit', commitment: commitmentOf(NONCE, key.pin), codeProof: codeProofOf(code, exchange), ...about, system: 'macos' });
  const other = await raw.hears('pair.nonce');
  raw.say({ t: 'pair.reveal', nonce: NONCE });
  const transcript = transcriptOf(exchange, other, { ...about, nonce: NONCE });
  const { proof } = await raw.hears('pair.proof');
  if (proof !== proofOf(code, 'A', transcript)) throw new Error('The other side does not know the code');
  raw.say({ t: 'pair.proof', proof: proofOf(code, 'B', transcript) });
  return { number: numberOf(transcript), exchange };
};

export const codeOf = async (computer: Computer): Promise<string> => {
  const { step } = await computer.browser.call('createLinkPairing');
  if (step.state !== 'waiting') throw new Error('No code');
  return step.code;
};

/** A linked computer that can then say whatever it likes. */
export const pairRaw = async (computer: Computer, name = 'Raw', more: object = {}): Promise<Raw & { key: Key; id: Id }> => {
  const key = newKey();
  const code = await codeOf(computer);
  const raw = await dialRaw(await computer.address(), key);
  await typeCode(raw, key, code, name);
  raw.say({ t: 'pair.confirm' });
  await stepIs(computer, 'confirm');
  await computer.browser.call('confirmLinkPairing', { body: {} });
  await raw.hears('pair.confirm');
  raw.say(helloOf(name, more));
  await raw.hears('hello');
  const id = machineIdOf(key.pin);
  await eventually('the raw one to be connected', async () => (await computer.state()).machines.some(machine => machine.id === id && machine.state !== 'offline'));
  return Object.assign(raw, { key, id });
};
