import net, { type AddressInfo, type Socket } from 'node:net';
import tls, { type TLSSocket } from 'node:tls';
import type { Log, Ms } from '@orc/contracts';
import type { Peer } from './channel.ts';
import { pinOf, type Identity } from './identity.ts';
import type { Reach } from './reach.ts';

/** Without a known key. Few, because nobody but a computer that is being paired has a reason to be here. */
const MAX_STRANGERS = 20;
const MAX_STRANGERS_PER_ADDRESS = 4;
/** Of one linked computer, beside those: the one it has, and the one that replaces it. */
const MAX_PER_PIN = 2;
const HANDSHAKE_MS = 10_000;
/** Strangers who pair hold a place while the owner reads numbers, so they get no more than this in all. */
const MAX_CONNECTIONS = 200;

export interface DoorParts {
  log: Log;
  /** 0 takes any free one. */
  port: number;
  bind: string;
  /** For an address without a port. */
  defaultPort: number;
  reach: Reach;
  identity(): Identity;
  isLinked(pin: string): boolean;
  /** Its key is proven, but not whether it is a known one. Nothing has been read yet. */
  onConnection(socket: TLSSocket, peer: Peer): void;
}

export interface Door {
  port(): number;
  isOpen(): boolean;
  open(): Promise<void>;
  /** Ends every connection that came in through it. */
  close(): Promise<void>;
  /** Throws when nobody is there, or not in time, or not in a network that counts. The key is up to the caller, before the first byte. */
  dial(address: string, timeoutMs: Ms): Promise<{ socket: TLSSocket; peer: Peer }>;
}

/** Null without a key, and when TLS took up an earlier session: then no key was proven this time. */
const peerOf = (socket: TLSSocket, dialled: string | null): Peer | null => {
  const key = socket.getPeerX509Certificate()?.publicKey.export({ type: 'spki', format: 'der' });
  if (!key || socket.isSessionReused()) return null;
  return { pin: pinOf(key), publicKey: key.toString('base64'), ip: socket.remoteAddress ?? '', dialled };
};

const SAFE = { minVersion: 'TLSv1.3', rejectUnauthorized: false } as const;

/**
 * The port for other computers, and the way to theirs. Only TLS 1.3, where both ends prove a key. `rejectUnauthorized` is off
 * because no authority vouches for these keys: whether one counts is decided by its fingerprint and by nothing else.
 */
export const createDoor = ({ log, port: wantedPort, bind, defaultPort, reach, identity, isLinked, onConnection }: DoorParts): Door => {
  let server: tls.Server | null = null;
  const sockets = new Set<Socket>();
  const strangers = new Set<Socket>();
  const places = new Map<string, number>();

  const welcome = (socket: TLSSocket, raw: Socket): void => {
    const peer = peerOf(socket, null);
    if (!peer || peer.pin === identity().pin) return void socket.destroy();
    if (isLinked(peer.pin)) {
      const taken = places.get(peer.pin) ?? 0;
      if (taken >= MAX_PER_PIN) return void socket.destroy();
      strangers.delete(raw);
      places.set(peer.pin, taken + 1);
      socket.once('close', () => {
        const left = (places.get(peer.pin) ?? 1) - 1;
        if (left > 0) places.set(peer.pin, left);
        else places.delete(peer.pin);
      });
    }
    onConnection(socket, peer);
  };

  return {
    port: () => (server?.address() as AddressInfo | null)?.port ?? wantedPort,
    isOpen: () => server !== null,
    open: async () => {
      if (server) return;
      const { key, cert } = identity();
      const next = tls.createServer({ ...SAFE, key, cert, requestCert: true, handshakeTimeout: HANDSHAKE_MS });
      // What TLS makes of a connection doesn't say which one it was made from, so they are found by their ends.
      const raws = new Map<string, Socket>();
      const nameOf = ({ remoteAddress, remotePort }: Socket) => `${remoteAddress}:${remotePort}`;
      next.maxConnections = MAX_CONNECTIONS;
      next.on('connection', (raw: Socket) => {
        raw.on('error', () => raw.destroy());
        const same = [...strangers].filter(other => other.remoteAddress === raw.remoteAddress).length;
        if (server !== next || strangers.size >= MAX_STRANGERS || same >= MAX_STRANGERS_PER_ADDRESS || !reach.allows(raw.localAddress, raw.remoteAddress)) return void raw.destroy();
        const name = nameOf(raw);
        raws.set(name, raw);
        sockets.add(raw);
        strangers.add(raw);
        raw.on('close', () => {
          raws.delete(name);
          sockets.delete(raw);
          strangers.delete(raw);
        });
      });
      next.on('tlsClientError', (_, socket) => socket.destroy());
      next.on('secureConnection', socket => {
        socket.on('error', () => socket.destroy());
        const raw = raws.get(nameOf(socket));
        if (!raw || server !== next) return void socket.destroy();
        socket.setNoDelay(true);
        welcome(socket, raw);
      });
      await new Promise<void>((resolve, reject) => {
        next.once('error', reject);
        next.listen({ host: bind, port: wantedPort }, () => {
          next.off('error', reject);
          next.on('error', error => log('warn', 'The port for linked computers had a problem', { message: error.message }));
          resolve();
        });
      });
      server = next;
    },
    close: async () => {
      const old = server;
      server = null;
      if (!old) return;
      const closed = new Promise<void>(resolve => old.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
    dial: (address, timeoutMs) =>
      new Promise((resolve, reject) => {
        const [host, port = String(defaultPort)] = address.split(':') as [string, string?];
        const raw = net.connect({ host, port: Number(port), family: 4 });
        let socket: TLSSocket | null = null;
        const fail = (message: string): void => {
          clearTimeout(timer);
          socket?.destroy();
          raw.destroy();
          reject(new Error(message));
        };
        const timer = setTimeout(() => fail('No answer in time'), timeoutMs);
        raw.on('error', error => fail(error.message));
        raw.on('close', () => fail('The connection was closed'));
        raw.on('connect', () => {
          if (!reach.allows(raw.localAddress, raw.remoteAddress)) return fail('This address is neither in the home network nor in Tailscale');
          raw.setNoDelay(true);
          const { key, cert } = identity();
          socket = tls.connect({ ...SAFE, socket: raw, key, cert });
          socket.on('error', error => fail(error.message));
          socket.on('secureConnect', () => {
            const peer = peerOf(socket!, address);
            if (!peer) return fail('It proved no key');
            clearTimeout(timer);
            resolve({ socket: socket!, peer });
          });
        });
      }),
  };
};
