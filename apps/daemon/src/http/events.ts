import {
  eventsQuerySchema,
  SOCKET_CLOSE_UNAUTHORIZED,
  SOCKET_MAX_BUFFER_BYTES,
  SOCKET_PING_MS,
  type Id,
  type ServerFrame,
  type StoredEvent,
} from '@orc/contracts';
import type { WebSocket } from 'ws';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { VERSION } from '../version.ts';
import type { Visitor } from './routes.ts';

const REPLAY_PAGE = 500;
/** While replaying, nothing more is read from the database than the client keeps up with. */
const REPLAY_BUFFER_BYTES = 1024 * 1024;
const DRAIN_POLL_MS = 20;
const HEARTBEAT_MS = 30_000;
/** A close is polite. A client that doesn't answer it is cut off. */
const CLOSE_GRACE_MS = 5000;
const STOP_GRACE_MS = 500;

export interface HubOptions {
  maxBufferBytes?: number;
  heartbeatMs?: number;
  pingMs?: number;
  closeGraceMs?: number;
}

interface Client {
  socket: WebSocket;
  deviceId: Id;
  isHostAllowed: Visitor['isHostAllowed'];
  /** The last event it was sent. */
  cursor: number;
  /** False while it still catches up from the database. */
  live: boolean;
  alive: boolean;
}

export interface EventHub {
  /** The device, host and origin have been checked. */
  connect(socket: WebSocket, query: unknown, visitor: Visitor): void;
  /** Resolves when every page is gone. One that doesn't answer is cut off. */
  stop(): Promise<void>;
}

/**
 * Sends every stored event to every open page. A client has a cursor, and only the event right
 * after it may follow, so a page never sees a gap or a repeat: both would leave wrong data on
 * screen without anyone noticing.
 */
export const createEventHub = ({ store, log }: Core, options: HubOptions = {}): EventHub => {
  const { maxBufferBytes = SOCKET_MAX_BUFFER_BYTES, heartbeatMs = HEARTBEAT_MS, pingMs = SOCKET_PING_MS, closeGraceMs = CLOSE_GRACE_MS } = options;
  const clients = new Set<Client>();

  const send = (client: Client, frame: ServerFrame): void => client.socket.send(JSON.stringify(frame));

  const close = (client: Client, code: number, reason: string): void => {
    clients.delete(client);
    client.socket.close(code, reason);
    setTimeout(() => client.socket.terminate(), closeGraceMs).unref();
  };
  const resync = (client: Client, why: Extract<ServerFrame, { t: 'resync' }>['why']): void => {
    send(client, { t: 'resync', why });
    close(client, 1000, why);
  };

  /** False when the client is gone or was sent away. */
  const deliver = (client: Client, event: StoredEvent, text?: string): boolean => {
    if (!clients.has(client)) return false;
    if (event.seq <= client.cursor) return true;
    // Text pieces were pruned between two pages of the replay.
    if (event.seq !== client.cursor + 1) {
      resync(client, 'pruned');
      return false;
    }
    client.socket.send(text ?? JSON.stringify({ t: 'event', event } satisfies ServerFrame));
    client.cursor = event.seq;
    return true;
  };

  const drained = async (client: Client): Promise<void> => {
    while (clients.has(client) && client.socket.bufferedAmount > REPLAY_BUFFER_BYTES) {
      await new Promise(done => setTimeout(done, DRAIN_POLL_MS));
    }
  };

  const replay = async (client: Client): Promise<void> => {
    while (clients.has(client)) {
      const page = store.read.events(client.cursor, REPLAY_PAGE);
      if (page.length === 0) {
        // Nothing can be committed between this read and the next line, so nothing falls in between.
        client.live = true;
        send(client, { t: 'caught_up', seq: client.cursor });
        return;
      }
      for (const event of page) if (!deliver(client, event)) return;
      // Also lets others work when a page follows a page.
      await new Promise(done => setImmediate(done));
      await drained(client);
    }
  };

  /** Sends the client away when its device or the address it uses is no longer allowed. */
  const mayStay = (client: Client): boolean => {
    if (store.read.device(client.deviceId)?.revokedAt !== null) close(client, SOCKET_CLOSE_UNAUTHORIZED, 'revoked');
    else if (!client.isHostAllowed()) close(client, 1008, 'host');
    return clients.has(client);
  };

  const onEvents = (events: StoredEvent[]): void => {
    const texts = new Map<number, string>();
    for (const client of [...clients]) {
      if (!client.live) continue;
      for (const event of events) {
        let text = texts.get(event.seq);
        if (text === undefined) texts.set(event.seq, (text = JSON.stringify({ t: 'event', event } satisfies ServerFrame)));
        if (!deliver(client, event, text)) break;
      }
      if (clients.has(client) && client.socket.bufferedAmount > maxBufferBytes) resync(client, 'slow_client');
    }
    if (events.some(({ type }) => type === 'device.revoked' || type === 'settings.updated')) for (const client of [...clients]) mayStay(client);
  };

  const unsubscribe = store.subscribe(onEvents);
  const heartbeat = setInterval(() => {
    for (const client of [...clients]) {
      if (!client.alive) {
        clients.delete(client);
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();
  // Page scripts can't see the socket's own pings, so they get a frame that shows the connection is alive.
  const pings = setInterval(() => {
    for (const client of clients) send(client, { t: 'ping' });
  }, pingMs);
  pings.unref();

  return {
    connect: (socket, query, visitor) => {
      const client: Client = { socket, deviceId: visitor.device?.id ?? '', isHostAllowed: visitor.isHostAllowed, cursor: 0, live: false, alive: true };
      socket.on('pong', () => void (client.alive = true));
      socket.on('close', () => void clients.delete(client));
      const wanted = eventsQuerySchema.safeParse(query);
      if (!wanted.success) return socket.close(1008, 'query');

      clients.add(client);
      // It was checked before the socket opened. What was revoked in between reached nobody.
      if (!mayStay(client)) return;
      client.cursor = wanted.data.after;
      const latestSeq = store.read.latestSeq();
      send(client, { t: 'hello', epoch: store.epoch, latestSeq, version: VERSION });
      if (wanted.data.epoch !== store.epoch) return resync(client, 'epoch');
      if (client.cursor > latestSeq || client.cursor < store.read.replayFloor()) return resync(client, 'pruned');
      replay(client).catch((error: unknown) => {
        log('error', 'Sending events to a page failed', describeError(error));
        clients.delete(client);
        socket.terminate();
      });
    },
    stop: async () => {
      unsubscribe();
      clearInterval(heartbeat);
      clearInterval(pings);
      await Promise.all(
        [...clients].map(client => {
          const gone = new Promise<void>(done => client.socket.once('close', () => done()));
          const late = setTimeout(() => client.socket.terminate(), STOP_GRACE_MS);
          close(client, 1001, 'stopping');
          return gone.finally(() => clearTimeout(late));
        }),
      );
    },
  };
};
