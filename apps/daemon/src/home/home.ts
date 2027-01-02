import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { AddressInfo, Socket } from 'node:net';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { OrcError, type HomeNetwork, type HomePairing } from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import type { Handlers } from '../http/routes.ts';
import { makeCertificate, readCertificate, type CertificateFacts, type HomeCertificate } from './certificate.ts';
import { homeAddresses, homeName, isNeighbour, type HomeAddress } from './networks.ts';

const FILE = 'home-network.json';
/** Far more than a home needs, but few enough that nobody there can fill this PC's memory. */
const MAX_CONNECTIONS = 500;
const MAX_CONNECTIONS_PER_ADDRESS = 60;

const fileSchema = z.object({ key: z.string(), cert: z.string() });

/** What tests change, so that nothing listens on a real network. */
export interface HomeOptions {
  bind?: string;
  addresses?(): HomeAddress[];
  name?: string | null;
}

export interface HomeParts {
  core: Core;
  /** The port stays the same, because it is part of the address people keep. 0 takes any free one. */
  port: number;
  /** A new server that speaks HTTPS and takes only these hosts. Not listening yet. */
  buildServer(tls: HomeCertificate, hosts: () => readonly string[]): Promise<FastifyInstance>;
  /** Makes a code that works only through this door. */
  newCode(): HomePairing;
  options?: HomeOptions;
}

export interface Home {
  handlers: Handlers;
  /** The certificate for other PCs, without its key. Null until it was made. */
  certificate(): Buffer | null;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Beside the port for phones. */
export const homePortFor = (mainPort: number): number => {
  if (mainPort === 0) return 0;
  return mainPort + 20 <= 65535 ? mainPort + 20 : mainPort - 20;
};

/**
 * Lets paired PCs in from the home network. Off until the owner turns it on. There is no plain
 * HTTP, not even to redirect: whoever is in the same network could read the device's cookie there
 * and give orders to agents that run programs on this PC.
 */
export const createHome = ({ core, port, buildServer, newCode, options = {} }: HomeParts): Home => {
  const { store, clock, log, dataDir, platform } = core;
  const { bind = '0.0.0.0', addresses = homeAddresses } = options;
  const file = path.join(dataDir, FILE);

  let app: FastifyInstance | null = null;
  let failure: string | null = null;
  /** Found at the start. Null when this PC's name can't be one in the network. */
  let name: string | null = null;
  /** There was a certificate, but it can't be used. A new one is up to the owner: every other PC has to trust it again. */
  let isDamaged = false;
  const sockets = new Set<Socket>();
  /** Servers that still take connections for a moment, although they are about to stop. */
  const closing = new WeakSet<FastifyInstance>();
  let own: { tls: HomeCertificate; facts: CertificateFacts } | null = null;

  const isWanted = (): boolean => store.read.settings().machine.homeNetwork;
  const openPort = (): number => (app?.server.address() as AddressInfo | null)?.port ?? port;

  /** Throws when the file is there but can't be read right now, for example because a backup holds it. */
  const load = (): void => {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    try {
      const tls = fileSchema.parse(JSON.parse(text));
      if (!new X509Certificate(tls.cert).checkPrivateKey(createPrivateKey(tls.key))) throw new Error('The key belongs to another certificate');
      own = { tls, facts: readCertificate(tls.cert) };
      isDamaged = false;
    } catch (error) {
      isDamaged = true;
      log('warn', 'The certificate for the home network is damaged', describeError(error));
    }
  };

  const makeNew = (): void => {
    const names = [...(name === null ? [] : [name]), ...addresses().map(({ address }) => address)];
    if (names.length === 0) throw new OrcError('unavailable', 'This computer is in no home network right now');
    const tls = makeCertificate(names, clock());
    writeFileSync(`${file}.new`, JSON.stringify(tls), { mode: 0o600 });
    renameSync(`${file}.new`, file);
    own = { tls, facts: readCertificate(tls.cert) };
    isDamaged = false;
    log('info', 'Made a new certificate for the home network', { names });
  };

  /** The names that the certificate vouches for and that lead here now. */
  const names = (): string[] => {
    const current = addresses().map(({ address }) => address);
    return (own?.facts.names ?? []).filter(known => known === name || current.includes(known));
  };
  const hosts = (): string[] => names().map(known => `${known}:${openPort()}`);

  const isExpired = (): boolean => own !== null && own.facts.expiresAt <= clock();

  const stateWith = (current: readonly string[]): HomeNetwork['state'] => {
    if (!isWanted()) return 'off';
    if (failure !== null) return 'failed';
    if (isDamaged || isExpired()) return 'needs_certificate';
    if (app === null) return 'opening';
    if (current.length === 0) return 'no_network';
    return names().length === 0 ? 'needs_certificate' : 'on';
  };

  const view = (): HomeNetwork => {
    const facts = own?.facts;
    const current = addresses().map(({ address }) => address);
    const state = stateWith(current);
    return {
      state,
      addresses: state === 'on' ? hosts().map(host => `https://${host}`) : [],
      port: openPort(),
      uncovered: state === 'on' ? [...(name === null ? [] : [name]), ...current].filter(known => !facts?.names.includes(known)) : [],
      note: state === 'failed' ? failure : null,
      certificate: facts ? { sha1: facts.sha1, sha256: facts.sha256, expiresAt: facts.expiresAt } : null,
    };
  };

  const close = async (): Promise<void> => {
    const server = app;
    app = null;
    if (!server) return;
    // A polite close waits for the other PC, which may be out of reach.
    for (const socket of server.websocketServer.clients) socket.terminate();
    closing.add(server);
    const closed = server.close();
    // The server knows only those that finished the handshake. Anybody could hold it up with one that didn't.
    for (const socket of sockets) socket.destroy();
    await closed;
  };

  const open = async (): Promise<void> => {
    if (app) return;
    failure = null;
    try {
      if (!own) load();
      if (isDamaged || isExpired()) return;
      if (!own) makeNew();
      const server = await buildServer(own!.tls, hosts);
      server.server.maxConnections = MAX_CONNECTIONS;
      server.server.on('connection', (socket: Socket) => {
        const { localAddress, remoteAddress } = socket;
        const same = [...sockets].filter(other => other.remoteAddress === remoteAddress).length;
        if (closing.has(server) || same >= MAX_CONNECTIONS_PER_ADDRESS || !isNeighbour(localAddress, remoteAddress, addresses())) return void socket.destroy();
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      });
      try {
        await server.listen({ host: bind, port });
      } catch (error) {
        await server.close();
        throw error;
      }
      app = server;
      log('info', `The home network can reach this computer on port ${openPort()}`);
    } catch (error) {
      const { code, syscall } = error as NodeJS.ErrnoException;
      // Windows also keeps ranges of ports to itself, and calls that a missing permission.
      failure =
        syscall === 'listen' && (code === 'EADDRINUSE' || code === 'EACCES') ? `Port ${port} on this computer is not free. Close the program that uses it, then try again` : (error as Error).message;
      log('warn', 'The home network address could not be opened', describeError(error));
    }
  };

  const save = (homeNetwork: boolean): void =>
    store.tx(w => {
      w.saveSettings({ machine: { homeNetwork } });
      w.emit({ type: 'settings.updated', payload: { settings: w.settings() }, projectId: null, at: clock() });
    });

  /** One change after the other, or turning it off could overtake turning it on. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(action: () => Promise<T>): Promise<T> => {
    const next = last.then(action, action);
    last = next.catch(() => {});
    return next;
  };

  return {
    handlers: {
      homeNetwork: view,
      turnOnHomeNetwork: () =>
        inTurn(async () => {
          if (!isWanted()) save(true);
          await open();
          return view();
        }),
      turnOffHomeNetwork: () =>
        inTurn(async () => {
          save(false);
          failure = null;
          await close();
          return view();
        }),
      renewHomeCertificate: () =>
        inTurn(async () => {
          makeNew();
          await close();
          if (isWanted()) await open();
          return view();
        }),
      createHomePairing: () => {
        if (view().state !== 'on') throw new OrcError('rule_broken', 'Turn on the home network address first');
        return newCode();
      },
    },
    certificate: () => own?.facts.file ?? null,
    start: () =>
      inTurn(async () => {
        name = options.name === undefined ? homeName(await platform.localName()) : options.name;
        if (isWanted()) return open();
        try {
          load();
        } catch (error) {
          // Tried again when it is turned on.
          log('warn', 'The certificate for the home network could not be read', describeError(error));
        }
      }),
    stop: () => inTurn(close),
  };
};
