import { lookup as lookUp } from 'node:dns/promises';
import net, { type AddressInfo, type Socket } from 'node:net';
import tls, { type TLSSocket } from 'node:tls';
import type { Log, Ms } from '@orc/contracts';
import type { Peer } from './channel.ts';
import { pinOf, type Identity } from './identity.ts';
import type { Reach } from './reach.ts';

/** Before anybody knows who it is, and the same again for those with an unknown key. Few, because nobody but a computer that is being paired has a reason to be here. */
const MAX_STRANGERS = 20;
const MAX_STRANGERS_PER_ADDRESS = 4;
/** Of one linked computer, beside those: the one it has, and the one that replaces it. */
const MAX_PER_PIN = 2;
const HANDSHAKE_MS = 5000;
/** Whatever else goes wrong. */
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
  /** Those that are linked now, with the addresses that are stored for them. */
  linked(): readonly { pin: string; addresses: readonly string[] }[];
  /** All numbers of a name. Left out: the system is asked. */
  lookup?(host: string): Promise<string[]>;
  /** Its key is proven, but not whether it is a known one. Nothing has been read yet. */
  onConnection(socket: TLSSocket, peer: Peer): void;
}

export interface Door {
  port(): number;
  isOpen(): boolean;
  open(): Promise<void>;
  /** Ends every connection that came in through it. */
  close(): Promise<void>;
  /** Was just paired: from here on it is no stranger any more, and its place is free for the next one. */
  welcome(socket: TLSSocket, pin: string): void;
  /** Throws when nobody is there, or not in time. Nothing at all is sent to where the address isn't in a network that counts. The key is up to the caller, before the first byte. */
  dial(address: string, timeoutMs: Ms): Promise<{ socket: TLSSocket; peer: Peer }>;
}

/** Null without a key, and when TLS took up an earlier session: then no key was proven this time. */
const peerOf = (socket: TLSSocket, dialled: string | null): Peer | null => {
  const key = socket.getPeerX509Certificate()?.publicKey.export({ type: 'spki', format: 'der' });
  if (!key || socket.isSessionReused()) return null;
  return { pin: pinOf(key), publicKey: key.toString('base64'), ip: socket.remoteAddress ?? '', dialled };
};

const numbersOf = async (host: string): Promise<string[]> => (net.isIPv4(host) ? [host] : (await lookUp(host, { family: 4, all: true })).map(({ address }) => address));

const SAFE = { minVersion: 'TLSv1.3', rejectUnauthorized: false } as const;

/**
 * The port for other computers, and the way to theirs. Only TLS 1.3, where both ends prove a key. `rejectUnauthorized` is off
 * because no authority vouches for these keys: whether one counts is decided by its fingerprint and by nothing else.
 */
export const createDoor = ({ log, port: wantedPort, bind, defaultPort, reach, identity, linked, lookup = numbersOf, onConnection }: DoorParts): Door => {
  let server: tls.Server | null = null;
  const sockets = new Set<Socket>();
  /** In the middle of the handshake, the oldest first. `isReserved`: on a place of a linked computer. */
  const shaking = new Map<Socket, { ip: string; isReserved: boolean }>();
  /** With a key that isn't linked, and where they come from. */
  const strangers = new Map<TLSSocket, string>();
  const places = new Map<string, number>();
  /** Where each linked computer came from last. */
  const origins = new Map<string, string>();

  /** Who it is isn't known before the end of the handshake, so places are kept for where linked computers are. */
  const placesFor = (ip: string): number =>
    MAX_PER_PIN * linked().filter(({ pin, addresses }) => origins.get(pin) === ip || addresses.some(address => address.split(':')[0] === ip)).length;
  /** A new one always gets in, and the oldest gives way: somebody who only holds places can't keep others out with that. */
  const admit = (raw: Socket): void => {
    const ip = raw.remoteAddress ?? '';
    const all = [...shaking];
    const reserved = placesFor(ip);
    const isReserved = reserved > 0;
    const rivals = all.filter(([, other]) => other.isReserved === isReserved);
    const same = rivals.filter(([, other]) => other.ip === ip);
    const isFull = isReserved ? same.length >= reserved : same.length >= MAX_STRANGERS_PER_ADDRESS;
    const oldest = isFull ? same[0] : !isReserved && rivals.length >= MAX_STRANGERS ? rivals[0] : undefined;
    if (oldest) {
      shaking.delete(oldest[0]);
      oldest[0].destroy();
    }
    shaking.set(raw, { ip, isReserved });
  };

  const settle = (socket: TLSSocket, pin: string): void => {
    strangers.delete(socket);
    if (socket.remoteAddress) origins.set(pin, socket.remoteAddress);
    places.set(pin, (places.get(pin) ?? 0) + 1);
    socket.once('close', () => {
      const left = (places.get(pin) ?? 1) - 1;
      if (left > 0) places.set(pin, left);
      else places.delete(pin);
    });
  };
  const receive = (socket: TLSSocket): void => {
    const peer = peerOf(socket, null);
    if (!peer || peer.pin === identity().pin) return void socket.destroy();
    if (linked().some(({ pin }) => pin === peer.pin)) {
      if ((places.get(peer.pin) ?? 0) >= MAX_PER_PIN) return void socket.destroy();
      settle(socket, peer.pin);
    } else {
      const same = [...strangers.values()].filter(ip => ip === peer.ip).length;
      if (strangers.size >= MAX_STRANGERS || same >= MAX_STRANGERS_PER_ADDRESS) return void socket.destroy();
      strangers.set(socket, peer.ip);
      socket.once('close', () => strangers.delete(socket));
    }
    onConnection(socket, peer);
  };
  /** The first number of it where computers may be. */
  const placeOf = async (host: string): Promise<string> => {
    const place = (await lookup(host)).find(number => net.isIPv4(number) && reach.leadsTo(number));
    if (place === undefined) throw new Error('This address is neither in the home network nor in Tailscale');
    return place;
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
        if (server !== next || !reach.allows(raw.localAddress, raw.remoteAddress)) return void raw.destroy();
        const name = nameOf(raw);
        raws.set(name, raw);
        sockets.add(raw);
        admit(raw);
        raw.on('close', () => {
          raws.delete(name);
          sockets.delete(raw);
          shaking.delete(raw);
        });
      });
      next.on('tlsClientError', (_, socket) => socket.destroy());
      next.on('secureConnection', socket => {
        socket.on('error', () => socket.destroy());
        const raw = raws.get(nameOf(socket));
        if (!raw || server !== next) return void socket.destroy();
        shaking.delete(raw);
        socket.setNoDelay(true);
        receive(socket);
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
    welcome: (socket, pin) => {
      // One that this computer dialled never had a place here.
      if (strangers.has(socket)) settle(socket, pin);
      else if (socket.remoteAddress) origins.set(pin, socket.remoteAddress);
    },
    dial: (address, timeoutMs) =>
      new Promise((resolve, reject) => {
        const [host, port = String(defaultPort)] = address.split(':') as [string, string?];
        let raw: Socket | null = null;
        let socket: TLSSocket | null = null;
        let isOver = false;
        const fail = (message: string): void => {
          isOver = true;
          clearTimeout(timer);
          socket?.destroy();
          raw?.destroy();
          reject(new Error(message));
        };
        const timer = setTimeout(() => fail('No answer in time'), timeoutMs);
        const connect = (place: string): void => {
          if (isOver) return;
          // To the number that was checked: a name could lead somewhere else the next time.
          const made = net.connect({ host: place, port: Number(port), family: 4 });
          raw = made;
          made.on('error', error => fail(error.message));
          made.on('close', () => fail('The connection was closed'));
          made.on('connect', () => {
            // Which of its own addresses this computer uses is only known now.
            if (!reach.allows(made.localAddress, made.remoteAddress)) return fail('This address is neither in the home network nor in Tailscale');
            made.setNoDelay(true);
            const { key, cert } = identity();
            const safe = tls.connect({ ...SAFE, socket: made, key, cert });
            socket = safe;
            safe.on('error', error => fail(error.message));
            safe.on('secureConnect', () => {
              const peer = peerOf(safe, address);
              if (!peer) return fail('It proved no key');
              clearTimeout(timer);
              resolve({ socket: safe, peer });
            });
          });
        };
        placeOf(host).then(connect, (error: Error) => fail(error.message));
      }),
  };
};
