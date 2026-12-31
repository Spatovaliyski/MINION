import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SOCKET_CLOSE_UNAUTHORIZED, SOCKET_PING_MS, type ServerFrame, type Store } from '@orc/contracts';
import { openStore } from '@orc/db';
import type { WebSocket } from 'ws';
import type { Core } from '../core.ts';
import { createEventHub, type EventHub } from './events.ts';
import type { Visitor } from './routes.ts';

const HOST = 'minion.localhost:1234';
const PHONE = 'pc.example.ts.net';

/** The part of a socket the hub uses. */
class Socket extends EventEmitter {
  bufferedAmount = 0;
  frames: ServerFrame[] = [];
  closed: [number, string] | null = null;
  send = (text: string) => void this.frames.push(JSON.parse(text));
  close = (code: number, reason: string) => void (this.closed ??= [code, reason]);
  ping = () => void this.emit('pong');
  terminate = () => void this.emit('close');
}

let dir: string;
let store: Store;
let hub: EventHub;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  dir = mkdtempSync(path.join(tmpdir(), 'orc-events-'));
  store = openStore(path.join(dir, 'test.db'));
  store.tx(w => {
    w.createDevice({ id: 'pc', name: 'PC', kind: 'local', tokenHash: 'a'.repeat(64), createdAt: 1 });
    w.createDevice({ id: 'phone', name: 'Phone', kind: 'remote', tokenHash: 'b'.repeat(64), createdAt: 1 });
    w.saveSettings({ machine: { allowedHosts: [PHONE] } });
  });
  hub = createEventHub({ store, log: () => {} } as unknown as Core);
});
afterEach(async () => {
  vi.useRealTimers();
  await hub.stop();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const isAllowed = (host: string) => host === HOST || store.read.settings().machine.allowedHosts.includes(host);
const connect = (deviceId: string, host = HOST) => {
  const socket = new Socket();
  hub.connect(socket as unknown as WebSocket, { after: '0', epoch: store.epoch }, { device: store.read.device(deviceId), isHostAllowed: () => isAllowed(host) } as unknown as Visitor);
  return socket;
};
const pings = ({ frames }: Socket) => frames.filter(frame => frame.t === 'ping').length;

it('shows every open page that the connection is alive', () => {
  const [one, two] = [connect('pc'), connect('phone', PHONE)];
  vi.advanceTimersByTime(3 * SOCKET_PING_MS);
  expect([pings(one), pings(two)]).toEqual([3, 3]);
  one.terminate();
  vi.advanceTimersByTime(SOCKET_PING_MS);
  expect([pings(one), pings(two)]).toEqual([3, 4]);
  two.terminate();
});

it('sends nothing to a device that was revoked while its socket opened', () => {
  // The visitor was looked up before, so it still says that all is well.
  const visitor = { device: store.read.device('phone'), isHostAllowed: () => true } as unknown as Visitor;
  store.tx(w => w.revokeDevice('phone', 2));
  const socket = new Socket();
  hub.connect(socket as unknown as WebSocket, { after: '0', epoch: store.epoch }, visitor);
  expect(socket.closed).toEqual([SOCKET_CLOSE_UNAUTHORIZED, 'revoked']);
  expect(socket.frames).toEqual([]);
});

it('sends nothing to an address that was taken away while its socket opened', () => {
  store.tx(w => w.saveSettings({ machine: { allowedHosts: [] } }));
  const socket = connect('phone', PHONE);
  expect(socket.closed).toEqual([1008, 'host']);
  expect(socket.frames).toEqual([]);
});
