import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import tls, { type TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LENDING, LINK_FRAME, linkMessage, type Lending, type LinkMessage } from '@orc/contracts';
import { makeCertificate } from '../home/certificate.ts';
import { openChannel, type Channel } from './channel.ts';
import { createDoor } from './door.ts';
import { createFrameReader, frameOf } from './frames.ts';
import { pinOf } from './identity.ts';
import { bindingOf, codeProofOf, commitmentOf, newLinkCode, numberOf, transcriptOf } from './proofs.ts';
import { createReach } from './reach.ts';
import { refusalOf } from './rights.ts';

const undo: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  undo.splice(0).forEach(step => step());
});

const pinOfPeer = (socket: TLSSocket) => pinOf(socket.getPeerX509Certificate()!.publicKey.export({ type: 'spki', format: 'der' }));
/** Both ends of one connection with the project's own certificates. */
const connect = async () => {
  const [a, b] = [makeCertificate(['a'], Date.now(), { isForLink: true }), makeCertificate(['b'], Date.now(), { isForLink: true })];
  const server = tls.createServer({ key: a.key, cert: a.cert, minVersion: 'TLSv1.3', requestCert: true, rejectUnauthorized: false });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const accepted = new Promise<TLSSocket>(resolve => server.once('secureConnection', resolve));
  const client = tls.connect({ host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, key: b.key, cert: b.cert, rejectUnauthorized: false });
  await new Promise<void>(resolve => client.once('secureConnect', () => resolve()));
  const other = await accepted;
  for (const socket of [client, other]) socket.on('error', () => {});
  undo.push(() => {
    client.destroy();
    server.close();
  });
  return { shows: other, types: client };
};

describe('what the link is built on', () => {
  it('has TLS take the own certificate from both ends, and gives both the same value to bind to', async () => {
    const [one, two] = [await connect(), await connect()];
    expect(pinOfPeer(one.shows)).toMatch(/^[0-9a-f]{64}$/);
    expect(pinOfPeer(one.shows)).not.toBe(pinOfPeer(one.types));
    expect(bindingOf(one.shows)).toEqual(bindingOf(one.types));
    expect(bindingOf(one.shows)).not.toEqual(bindingOf(two.shows));
  });

  it('has a certificate for both ends that stays readable beyond 2050', () => {
    const { cert } = makeCertificate(['x'], Date.UTC(2040, 0, 2), { days: 20 * 365, isForLink: true });
    const whole = new X509Certificate(cert);
    expect(new Date(whole.validTo).getUTCFullYear()).toBe(2059);
    expect(whole.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2']);
  });
});

describe('proofs', () => {
  const exchange = { binding: Buffer.alloc(32, 1), pinA: 'a'.repeat(64), pinB: 'b'.repeat(64) };
  const [a, b] = [{ nonce: '1'.repeat(64), name: 'PC', version: '1' }, { nonce: '2'.repeat(64), name: 'Mac', version: '1' }];

  it('change with everything that was said', () => {
    const all = [
      transcriptOf(exchange, a, b),
      transcriptOf({ ...exchange, pinA: 'c'.repeat(64) }, a, b),
      transcriptOf({ ...exchange, binding: Buffer.alloc(32, 2) }, a, b),
      transcriptOf(exchange, { ...a, name: 'PC2' }, b),
      transcriptOf(exchange, a, { ...b, version: '2' }),
      transcriptOf(exchange, a, { ...b, nonce: '3'.repeat(64) }),
    ];
    expect(new Set(all.map(one => one.toString('hex'))).size).toBe(all.length);
    for (const one of all) expect(numberOf(one)).toMatch(/^\d{6}$/);
    expect(commitmentOf(b.nonce, exchange.pinB)).not.toBe(commitmentOf(b.nonce, exchange.pinA));
    expect(codeProofOf('A', exchange)).not.toBe(codeProofOf('B', exchange));
  });

  it('start from a code of 80 bits', () => expect(newLinkCode()).toMatch(/^[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}$/));
});

describe('frames', () => {
  it('come out whole, however they were cut', () => {
    const bytes = Buffer.concat([frameOf(LINK_FRAME.json, Buffer.from('{"a":1}')), frameOf(LINK_FRAME.binary, Buffer.alloc(3000, 7))]);
    for (const size of [1, 4, 6, 1000, bytes.length]) {
      const reader = createFrameReader(() => true);
      const out = [];
      for (let at = 0; at < bytes.length; at += size) {
        reader.push(bytes.subarray(at, at + size));
        for (let frame = reader.next(); frame; frame = reader.next()) out.push([frame.kind, frame.body.length]);
      }
      expect(out).toEqual([[1, 7], [2, 3000]]);
      expect(reader.isPartial()).toBe(false);
    }
  });

  it('are refused by their header, before anything of them is kept', () => {
    const reader = createFrameReader((_, length) => length < 10);
    reader.push(frameOf(LINK_FRAME.json, Buffer.alloc(10)).subarray(0, 5));
    expect(() => reader.next()).toThrow();
  });
});

describe('a channel', () => {
  const channels = async () => {
    const { shows, types } = await connect();
    const heard: [LinkMessage, Buffer | null][] = [];
    const closed = vi.fn();
    const peer = { pin: '', publicKey: '', ip: '127.0.0.1', dialled: null };
    const [here, there] = [openChannel(shows, peer, () => {}), openChannel(types, peer, () => {})];
    const listen = (channel: Channel, isStrict = false) =>
      channel.listen({ sides: ['main', 'helper'], isSameVersion: true, isStrict, onMessage: (message, bytes) => heard.push([message, bytes]), onClose: closed });
    return { here, there, heard, closed, listen, types };
  };
  const piece = (bytes: number) => linkMessage('pack.chunk', { jobId: 'j', epoch: 1, seq: 1, bytes, isLast: true });

  it('gives a message its bytes, and nothing while it is paused', async () => {
    const { here, there, heard, listen } = await channels();
    listen(here);
    here.pause();
    there.send(piece(3), Buffer.from('abc'));
    there.send(linkMessage('ping', {}));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(heard).toEqual([]);
    here.resume();
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    expect(heard[0]![1]?.toString()).toBe('abc');
    expect(heard[1]).toEqual([linkMessage('ping', {}), null]);
  });

  it('ends when the bytes are not as many as were named', async () => {
    const { here, there, heard, closed, listen } = await channels();
    listen(here);
    there.send(piece(3), Buffer.from('abcd'));
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(heard).toEqual([]);
  });

  it('ends when a frame takes too long, but not for many that arrive in time', async () => {
    const { here, closed, listen, types } = await channels();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const breathe = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    const frame = frameOf(LINK_FRAME.json, Buffer.from(JSON.stringify(linkMessage('ping', {}))));
    const received = () => new Promise<void>(resolve => here.socket.once('data', () => resolve()));
    listen(here);
    // Always cut in the middle, so the beginning of one waits all the time.
    let next = received();
    types.write(frame.subarray(0, 8));
    await next;
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(20_000);
      next = received();
      types.write(Buffer.concat([frame.subarray(8), frame.subarray(0, 8)]));
      await next;
      await breathe();
    }
    expect(closed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(closed).toHaveBeenCalledOnce();
  });

  it('delivers all that was said before it was closed, and does not wait for somebody who never reads', async () => {
    // Only the test lets time pass, so the limit can't be what ends it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const read = await channels();
    // More than the system takes at once, so some of it is still here when it is closed.
    const body = Buffer.alloc(250_000, 7);
    for (let i = 0; i < 48; i++) read.there.send(piece(body.length), body);
    read.there.send(linkMessage('job.gone', { jobId: 'j', epoch: 1 }));
    const closing = read.there.close();
    expect(read.types.writableLength).toBeGreaterThan(0);
    read.listen(read.here);
    await closing;
    await new Promise<void>(resolve => (read.here.socket.closed ? resolve() : read.here.socket.once('close', () => resolve())));
    expect(read.heard).toHaveLength(49);
    expect(read.heard.at(-1)![0]).toMatchObject({ t: 'job.gone', jobId: 'j' });

    const unread = await channels();
    for (let i = 0; i < 48; i++) unread.there.send(piece(body.length), body);
    const over = unread.there.close();
    vi.advanceTimersByTime(1000);
    await over;
    expect(unread.types.destroyed).toBe(true);
  });

  it('ends at the first wrong word of a stranger', async () => {
    const { here, there, closed, listen } = await channels();
    listen(here, true);
    there.send(linkMessage('pair.confirm', {}));
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });
});

describe('where computers may be', () => {
  const addresses = () => [{ address: '192.168.1.2', netmask: '255.255.255.0' }];
  const reachOf = async (tailnet: () => Promise<string[]>, hasTailnetRange = () => true) => {
    const reach = createReach({ log: () => {}, addresses, tailnet, hasTailnetRange });
    await reach.refresh();
    return reach;
  };

  it('is the home network', async () => {
    const reach = await reachOf(async () => []);
    expect(reach.allows('192.168.1.2', '192.168.1.77')).toBe(true);
    for (const other of ['192.168.2.1', '8.8.8.8', '::1', undefined]) expect(reach.allows('192.168.1.2', other), other).toBe(false);
    expect(reach.allows('10.0.0.1', '10.0.0.2')).toBe(false);
  });

  it('is the range of Tailscale only when Tailscale says that this address is its own', async () => {
    const none = await reachOf(async () => []);
    expect(none.allows('100.64.0.1', '100.64.0.2')).toBe(false);
    const broken = await reachOf(() => Promise.reject(new Error('no')));
    expect(broken.allows('100.64.0.1', '100.64.0.2')).toBe(false);
    const reach = await reachOf(async () => ['100.64.0.1']);
    expect(reach.allows('100.64.0.1', '100.99.0.2')).toBe(true);
    expect(reach.allows('100.64.0.9', '100.99.0.2')).toBe(false);
    expect(reach.allows('100.64.0.1', '192.168.1.3')).toBe(false);
    expect(reach.own()).toEqual(['192.168.1.2', '100.64.0.1']);
  });

  it('opens no connection to any other, and only to the very number that it looked at', async () => {
    const made = makeCertificate(['x'], Date.now(), { isForLink: true });
    let calls = 0;
    const server = tls.createServer({ key: made.key, cert: made.cert, requestCert: true, rejectUnauthorized: false }, socket => void socket.on('error', () => {}));
    server.on('connection', () => calls++);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    undo.push(() => void server.close());
    const { port } = server.address() as net.AddressInfo;
    const doorIn = (address: string, lookup?: (host: string) => Promise<string[]>) => {
      const reach = createReach({ log: () => {}, addresses: () => [{ address, netmask: '255.255.255.0' }], tailnet: async () => [], hasTailnetRange: () => false });
      const own = makeCertificate(['y'], Date.now(), { isForLink: true });
      return createDoor({ log: () => {}, port: 0, bind: '127.0.0.1', defaultPort: port, reach, identity: () => ({ ...own, pin: '', id: '' }), linked: () => [], onConnection: () => {}, ...(lookup && { lookup }) });
    };
    const connect = vi.spyOn(net, 'connect');
    for (const address of [`127.0.0.1:${port}`, `localhost:${port}`, '8.8.8.8', '0.0.0.0']) await expect(doorIn('192.168.1.2').dial(address, 2000), address).rejects.toThrow('neither in the home network');
    await expect(doorIn('127.0.0.1', async () => []).dial('mac.local', 2000)).rejects.toThrow('neither in the home network');
    await expect(doorIn('127.0.0.1', () => new Promise(() => {})).dial('mac.local', 100)).rejects.toThrow('No answer in time');
    expect(connect).not.toHaveBeenCalled();
    expect(calls).toBe(0);

    const { socket, peer } = await doorIn('127.0.0.1', async () => ['8.8.8.8', '127.0.0.1']).dial('mac.local', 5000);
    expect(connect.mock.calls.map(([options]) => (options as unknown as net.TcpNetConnectOpts).host)).toEqual(['127.0.0.1']);
    expect(peer).toMatchObject({ ip: '127.0.0.1', dialled: 'mac.local' });
    socket.destroy();
    connect.mockRestore();
  });

  it('does not start Tailscale when nothing points to it', async () => {
    const tailnet = vi.fn(async () => ['100.64.0.1']);
    await reachOf(tailnet, () => false);
    expect(tailnet).not.toHaveBeenCalled();
  });
});

describe('what this computer does for another one', () => {
  const lending: Lending = { ...DEFAULT_LENDING, mode: 'custom', reports: true, roles: ['developer'] };
  const check = { work: { kind: 'check' as const }, full: false, foreign: false };
  const change = (role: string) => ({ ...check, work: { kind: 'change' as const, taskId: 't', role, accountKey: 'a' } });
  const report = { ...check, work: { kind: 'report' as const, taskId: 't', role: 'x', accountKey: 'a' } };

  it.each([
    ['off', DEFAULT_LENDING, check, 'lending'],
    ['checks', { ...lending, mode: 'checks' as const }, check, null],
    ['checks', { ...lending, mode: 'checks' as const }, report, 'lending'],
    ['custom', lending, report, null],
    ['custom without reports', { ...lending, reports: false }, report, 'lending'],
    ['custom', lending, change('developer'), null],
    ['custom', lending, change('designer'), 'role'],
    ['no agents without limits', lending, { ...change('developer'), full: true }, 'full'],
    ['no work of others', lending, { ...check, foreign: true }, 'foreign'],
  ])('follows its owner: %s', (_, chosen, offer, expected) => expect(refusalOf(chosen, offer)).toBe(expected));
});
