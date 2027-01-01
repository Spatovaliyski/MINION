import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import {
  findAnswerSchema,
  findRequestSchema,
  LINK_FIND_BYTES,
  LINK_FIND_GROUP,
  LINK_FIND_MAX,
  LINK_FIND_MS,
  LINK_FIND_PORT,
  type Finding,
  type FoundMachine,
  type Log,
  type Ms,
} from '@orc/contracts';
import { isNeighbour, type HomeAddress } from '../home/networks.ts';

/** A packet can get lost. */
const ASK_AT_MS = [0, 400, 1200];
const ANSWER_WINDOW_MS = 1000;
/** In one window, for all who ask. And one for each. */
const MAX_ANSWERS = 5;

export type FindSocket = Pick<dgram.Socket, 'on' | 'send' | 'close' | 'addMembership' | 'setMulticastTTL' | 'setMulticastInterface'> & {
  bind(port: number, address: string | undefined, ready: () => void): unknown;
};

export interface FinderParts {
  log: Log;
  clock(): Ms;
  addresses(): HomeAddress[];
  /** What tests change, so that nothing reaches a real network. */
  port?: number;
  bind?: string;
  newSocket?(): FindSocket;
}

export interface Finder {
  /** Tells whoever asks that this computer is pairing, until `hide`. Nothing is ever sent unasked. */
  show(about: { name: string; port: number }): void;
  hide(): void;
  /** Asks the home network who shows a code. What answers is a suggestion and proves nothing. */
  look(): Finding;
  found(): Finding;
  stop(): void;
}

const parse = <T>(schema: { safeParse(value: unknown): { success: boolean; data?: T } }, packet: Buffer): T | null => {
  if (packet.length > LINK_FIND_BYTES) return null;
  try {
    return schema.safeParse(JSON.parse(packet.toString('utf8'))).data ?? null;
  } catch {
    return null;
  }
};

export const createFinder = ({ log, clock, addresses, port = LINK_FIND_PORT, bind, newSocket }: FinderParts): Finder => {
  const create = newSocket ?? (() => dgram.createSocket({ type: 'udp4', reuseAddr: true }) as FindSocket);
  let answering: FindSocket | null = null;
  let search: { sockets: FindSocket[]; timers: NodeJS.Timeout[]; endsAt: Ms } | null = null;
  const found = new Map<string, FoundMachine>();

  const open = (at: number, address: string | undefined, onMessage: (packet: Buffer, from: dgram.RemoteInfo) => void, onReady: (socket: FindSocket) => void): FindSocket => {
    const socket = create();
    // Not worth more than a line in the log: the address can always be typed.
    socket.on('error', error => log('warn', 'Looking for computers in the home network had a problem', { message: error.message }));
    socket.on('message', onMessage);
    socket.bind(at, address, () => {
      try {
        onReady(socket);
      } catch (error) {
        log('warn', 'This network does not let computers look for each other', { message: (error as Error).message });
      }
    });
    return socket;
  };
  const close = (socket: FindSocket): void => {
    try {
      socket.close();
    } catch {
      // It never opened.
    }
  };

  const hide = (): void => {
    if (answering) close(answering);
    answering = null;
  };
  const endSearch = (): void => {
    for (const timer of search?.timers ?? []) clearTimeout(timer);
    search?.sockets.forEach(close);
    search = null;
  };
  const view = (): Finding => ({ endsAt: search?.endsAt ?? null, machines: [...found.values()] });

  return {
    show: ({ name, port: linkPort }) => {
      hide();
      let recent: { address: string; at: Ms }[] = [];
      const socket = open(
        port,
        bind,
        (packet, { address, port: from }) => {
          if (answering !== socket) return;
          const request = parse(findRequestSchema, packet);
          if (!request || !addresses().some(own => isNeighbour(own.address, address, [own]))) return;
          const now = clock();
          recent = recent.filter(({ at }) => Math.abs(now - at) < ANSWER_WINDOW_MS);
          if (recent.length >= MAX_ANSWERS || recent.some(answer => answer.address === address)) return;
          recent.push({ address, at: now });
          const answer = Buffer.from(JSON.stringify({ t: 'minion-here', v: 1, nonce: request.nonce, name, port: linkPort }));
          // Whoever pretends to be another address gets no more sent there than they sent themselves.
          if (answer.length <= packet.length) socket.send(answer, from, address);
        },
        ready => {
          ready.setMulticastTTL(1);
          for (const { address } of addresses()) ready.addMembership(LINK_FIND_GROUP, address);
        },
      );
      answering = socket;
    },
    hide,
    look: () => {
      endSearch();
      found.clear();
      const nonce = randomBytes(16).toString('hex');
      const request = Buffer.from(JSON.stringify({ t: 'minion-find', v: 1, nonce }).padEnd(LINK_FIND_BYTES));
      const timers: NodeJS.Timeout[] = [];
      const sockets = addresses().map(own =>
        open(
          0,
          own.address,
          (packet, { address }) => {
            if (!search) return;
            const answer = parse(findAnswerSchema, packet);
            if (answer?.nonce !== nonce || !isNeighbour(own.address, address, [own])) return;
            // The first answer of an address stays, or a second one could change where a click leads.
            if (found.has(address) || found.size >= LINK_FIND_MAX) return;
            found.set(address, { name: answer.name, address: `${address}:${answer.port}` });
          },
          socket => {
            socket.setMulticastTTL(1);
            socket.setMulticastInterface(own.address);
            for (const at of ASK_AT_MS) timers.push(setTimeout(() => search?.sockets.includes(socket) && socket.send(request, port, LINK_FIND_GROUP), at));
          },
        ),
      );
      timers.push(setTimeout(endSearch, LINK_FIND_MS));
      search = { sockets, timers, endsAt: clock() + LINK_FIND_MS };
      return view();
    },
    found: view,
    stop: () => {
      hide();
      endSearch();
      found.clear();
    },
  };
};
