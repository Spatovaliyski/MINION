import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LENDING, LINK_FRAME, LINK_MAX_FRAME_BYTES, linkMessageNames, MCP_PATH, routes, toolNames, TYPED_CODE_TTL_MS, type RouteName } from '@orc/contracts';
import { hashToken, newAgentToken } from '../access/tokens.ts';
import { send } from '../testing/bench.ts';
import { frameOf } from './frames.ts';
import { pinOf } from './identity.ts';
import { bindingOf, commitmentOf, newLinkCode, numberOf, proofOf, transcriptOf } from './proofs.ts';
import {
  codeOf,
  connected,
  dialRaw,
  eventually,
  everythingStored,
  greetAs,
  helloOf,
  introduce,
  newKey,
  pair,
  pairRaw,
  rawOf,
  startComputer,
  stepIs,
  stolenKey,
  stopComputers,
  typeCode,
  type Computer,
  type Key,
  type Raw,
} from './testing/link-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const two = () => Promise.all([startComputer('PC'), startComputer('Mac')]);
const nobody = async (...computers: Computer[]) => {
  for (const computer of computers) expect((await computer.state()).machines, computer.name).toEqual([]);
};

describe('the door', () => {
  it('cuts off an unknown, missing or former key and a resumed session before it reads a byte', async () => {
    const pc = await startComputer('PC');
    const address = await pc.address();
    for (const key of [newKey(), null]) {
      const raw = await dialRaw(address, key);
      raw.say(helloOf('Mac'));
      await raw.closed;
      expect(raw.bytes()).toBe(0);
    }
    const former = await pairRaw(pc);
    await pc.browser.call('unlinkMachine', { params: { id: former.id } });
    await former.closed;
    const back = await dialRaw(address, former.key);
    back.say(helloOf('Mac'));
    await back.closed;
    expect(back.heard.map(({ t }) => t)).toEqual(['unlink']);

    // Somebody who pairs is let in, but not with what is left of an earlier connection.
    await codeOf(pc);
    const key = newKey();
    const first = await dialRaw(address, key);
    const session = await new Promise<Buffer>(resolve => first.socket.once('session', resolve));
    const again = await dialRaw(address, key, { session });
    expect(again.socket.isSessionReused()).toBe(true);
    await again.closed;
    expect(first.isClosed()).toBe(false);
    await expect(dialRaw(address, newKey(), { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' })).rejects.toThrow();
  });

  it('says nothing to a computer that answers at a known address with another key', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    const id = await mac.id();
    await mac.app.stop();
    const fake = newKey();
    const visitors: Raw[] = [];
    let calls = 0;
    const server = tls.createServer({ key: fake.key, cert: fake.cert, requestCert: true, rejectUnauthorized: false }, socket => void visitors.push(rawOf(socket)));
    server.on('connection', () => calls++);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    pc.app.store.tx(w => w.updateMachine(id, { addresses: [`127.0.0.1:${port}`] }));
    await eventually('the PC to try again and again', async () => calls > 3);
    await Promise.all(visitors.map(({ closed }) => closed));
    expect(visitors.filter(visitor => visitor.bytes() > 0)).toEqual([]);
    expect((await pc.state()).machines[0]?.state).toBe('offline');
    server.close();
  });

  it('keeps room for linked computers however many strangers come', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    await mac.restart();
    const { port } = (await pc.state()).local!;
    const strangers = Array.from({ length: 100 }, () => net.connect({ port, host: '127.0.0.1' }).on('error', () => {}));
    await eventually('most of them to be gone', async () => strangers.filter(({ destroyed }) => !destroyed).length <= 4);
    await mac.restart();
    await connected(pc, mac);
    strangers.forEach(socket => socket.destroy());
  });

  it.each([
    ['where it came from before', false],
    ['another address, or after a restart', true],
  ])('lets a linked computer in while strangers from many addresses take every place, from %s', async (_, isRestarted) => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    const macId = await mac.id();
    await mac.browser.call('turnOffLink');
    await eventually('the Mac to be away', async () => (await pc.state()).machines[0]?.state === 'offline');
    // The PC can't dial out.
    pc.app.store.tx(w => w.updateMachine(macId, { addresses: [] }));
    if (isRestarted) await pc.restart();
    const { port } = (await pc.state()).local!;
    let isOver = false;
    let came = 0;
    const strangers = new Set<net.Socket>();
    /** Never says a word. Whoever held a place to the end of the time for it takes one again at once, so that none is ever free for long. */
    const hold = (localAddress: string): void => {
      if (isOver) return;
      came++;
      const since = performance.now();
      const socket = net.connect({ port, host: '127.0.0.1', localAddress });
      strangers.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => {
        strangers.delete(socket);
        if (performance.now() - since > 3000) hold(localAddress);
        else setTimeout(hold, 200, localAddress);
      });
    };
    for (let i = 0; i < 36; i++) hold(`127.0.0.${2 + (i % 6)}`);
    await eventually('all places to be taken', async () => came > 36);
    await mac.browser.call('turnOnLink');
    await connected(pc, mac);

    isOver = true;
    strangers.forEach(socket => socket.destroy());
  });

  it('counts nobody as a stranger who was paired', async () => {
    const pc = await startComputer('PC');
    const all = [];
    // More than strangers may have places from one address.
    for (let i = 0; i < 6; i++) all.push(await pairRaw(pc, `Raw ${i}`));
    expect(all.filter(raw => raw.isClosed())).toEqual([]);
    expect((await pc.state()).machines.map(({ state }) => state)).toEqual(all.map(() => 'connected'));
  });

  it('is no web server, and has no route for anybody', async () => {
    const pc = await startComputer('PC');
    const { port } = (await pc.state()).local!;
    await expect(new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/link' }, resolve).on('error', reject))).rejects.toThrow();
    const raw = await pairRaw(pc);
    raw.write(Buffer.from('POST /api/link HTTP/1.1\r\nhost: minion.localhost\r\n\r\n'));
    await raw.closed;
    expect(Buffer.from(JSON.stringify(raw.heard)).toString()).not.toContain('HTTP');
  });
});

describe('pairing', () => {
  it('gives no nonce for a wrong code, keeps the right one, and then no longer listens to that address', async () => {
    const pc = await startComputer('PC');
    const code = await codeOf(pc);
    const address = await pc.address();
    const guess = async (key: Key, text: string) => {
      const raw = await dialRaw(address, key);
      void typeCode(raw, key, text).catch(() => {});
      await raw.closed;
      return raw.heard.map(({ t }) => t);
    };
    for (let tries = 0; tries < 9; tries++) expect(await guess(newKey(), newLinkCode())).toEqual(['pair.cancel']);
    expect(await pc.pairing()).toMatchObject({ step: { state: 'waiting', code } });
    await guess(newKey(), newLinkCode());
    // Right, but too late: it hears the same as before.
    expect(await guess(newKey(), code)).toEqual(['pair.cancel']);
    pc.clock.offset += 61_000;
    const key = newKey();
    const raw = await dialRaw(address, key);
    await typeCode(raw, key, code);
    await stepIs(pc, 'number');
  });

  it('uses the code up as soon as it was right, also when that one hangs up', async () => {
    const pc = await startComputer('PC');
    const code = await codeOf(pc);
    const key = newKey();
    const raw = await dialRaw(await pc.address(), key);
    void typeCode(raw, key, code).catch(() => {});
    await raw.hears('pair.nonce');
    raw.end();
    expect(await stepIs(pc, 'failed')).toMatchObject({ problem: 'disconnected' });
    const next = await dialRaw(await pc.address(), newKey());
    await next.closed;
    expect(next.bytes()).toBe(0);
  });

  it('ends at a fake that has the name of the right one, and the same code then works with that', async () => {
    const [pc, mac] = await two();
    const code = await codeOf(pc);
    const fake = newKey();
    const heard: Raw[] = [];
    const server = tls.createServer({ key: fake.key, cert: fake.cert, requestCert: true, rejectUnauthorized: false }, socket => {
      const raw = rawOf(socket);
      heard.push(raw);
      // It takes the word of the Mac and shows a number, but it can't prove that it knows the code.
      void raw.hears('pair.commit').then(async ({ version }) => {
        raw.say({ t: 'pair.nonce', nonce: 'd'.repeat(64), name: 'PC', version, system: 'windows' });
        await raw.hears('pair.reveal');
        raw.say({ t: 'pair.proof', proof: 'e'.repeat(64) });
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await mac.browser.call('joinLink', { body: { address: `127.0.0.1:${port}`, code } });
    expect(await stepIs(mac, 'failed')).toMatchObject({ problem: 'failed' });
    server.close();
    expect(JSON.stringify(heard[0]!.heard)).not.toContain(code);
    expect(await pc.pairing()).toMatchObject({ step: { state: 'waiting', code } });
    await mac.browser.call('joinLink', { body: { address: await pc.address(), code } });
    await Promise.all([stepIs(pc, 'number'), stepIs(mac, 'number')]);
    await nobody(pc, mac);
  });

  it('shows two numbers when somebody is in between, even one who knows the code', async () => {
    const [pc, mac] = await two();
    const code = await codeOf(pc);
    const middle = newKey();
    const arrived = new Promise<Raw>(resolve => {
      const server = tls.createServer({ key: middle.key, cert: middle.cert, requestCert: true, rejectUnauthorized: false }, socket => {
        resolve(rawOf(socket));
        server.close();
      });
      server.listen(0, '127.0.0.1', async () => {
        const { port } = server.address() as net.AddressInfo;
        await mac.browser.call('joinLink', { body: { address: `127.0.0.1:${port}`, code } });
      });
    });
    const toMac = await arrived;
    const commit = await toMac.hears('pair.commit');

    // Without the code it can only pass on what it hears, and that belongs to the other connection.
    const relay = await dialRaw(await pc.address(), middle);
    relay.say(commit);
    expect(await relay.hears('pair.cancel')).toMatchObject({ problem: 'wrong_code' });

    const toPc = await dialRaw(await pc.address(), middle);
    await typeCode(toPc, middle, code, 'Mac');
    const there = await stepIs(pc, 'number');
    const pinB = pinOf(toMac.socket.getPeerX509Certificate()!.publicKey.export({ type: 'spki', format: 'der' }));
    const exchange = { binding: bindingOf(toMac.socket), pinA: middle.pin, pinB };
    const own = { nonce: 'd'.repeat(64), name: 'PC', version: commit.version };
    toMac.say({ t: 'pair.nonce', ...own, system: 'windows' });
    const { nonce } = await toMac.hears('pair.reveal');
    expect(commitmentOf(nonce, pinB)).toBe(commit.commitment);
    const transcript = transcriptOf(exchange, own, { nonce, name: commit.name, version: commit.version });
    toMac.say({ t: 'pair.proof', proof: proofOf(code, 'A', transcript) });
    await stepIs(mac, 'number');
    const number = 'number' in there ? there.number : '';
    expect(numberOf(transcript)).not.toBe(number);

    await mac.browser.call('confirmLinkPairing', { body: { number } });
    expect(await stepIs(mac, 'failed')).toMatchObject({ problem: 'wrong_number' });
    await nobody(pc, mac);
  });

  it('stores nothing after a wrong number, one yes, a no, a pause that is too long or a restart', async () => {
    const [pc, mac] = await two();
    const secrets: string[] = [];
    const begin = async () => {
      const { code, number } = await introduce(pc, mac);
      secrets.push(code, `"${number}"`);
      return number;
    };
    const number = await begin();
    await mac.browser.call('confirmLinkPairing', { body: { number: number === '000000' ? '000001' : '000000' } });
    for (const computer of [pc, mac]) expect(await stepIs(computer, 'failed')).toMatchObject({ problem: 'wrong_number' });

    await mac.browser.call('confirmLinkPairing', { body: { number: await begin() } });
    await stepIs(pc, 'confirm');
    await nobody(pc, mac);
    await pc.browser.call('rejectLinkPairing');
    for (const computer of [pc, mac]) expect(await stepIs(computer, 'failed')).toMatchObject({ problem: 'rejected' });

    await begin();
    pc.clock.offset += TYPED_CODE_TTL_MS;
    for (const computer of [pc, mac]) expect(await stepIs(computer, 'failed')).toMatchObject({ problem: 'expired' });
    const late = await codeOf(pc);
    pc.clock.offset += TYPED_CODE_TTL_MS;
    await mac.browser.call('joinLink', { body: { address: await pc.address(), code: late } });
    expect(await stepIs(mac, 'failed')).toMatchObject({ problem: 'wrong_code' });

    await begin();
    await pc.restart();
    expect(await stepIs(mac, 'failed')).toMatchObject({ problem: expect.stringMatching(/rejected|disconnected/) });
    expect(await pc.pairing()).toBeNull();
    await nobody(pc, mac);

    for (const computer of [pc, mac]) {
      const all = everythingStored(computer) + computer.log.join('\n') + JSON.stringify(computer.app.store.read.events(0, 1000));
      for (const secret of secrets) expect(all.includes(secret), computer.name).toBe(false);
    }
  });

  it('refuses itself, a changed step and a nonce that was not the promised one', async () => {
    const pc = await startComputer('PC');
    const code = await codeOf(pc);
    await pc.browser.call('cancelLinkPairing');
    await pc.browser.call('joinLink', { body: { address: await pc.address(), code } });
    expect(await stepIs(pc, 'failed')).toMatchObject({ problem: 'same_machine' });

    for (const lie of [{ t: 'pair.reveal', nonce: 'f'.repeat(64) }, { t: 'pair.confirm' }, helloOf('x')]) {
      const next = await codeOf(pc);
      const key = newKey();
      const raw = await dialRaw(await pc.address(), key);
      const say = raw.say;
      raw.say = message => say((message as { t: string }).t === 'pair.reveal' ? lie : message);
      void typeCode(raw, key, next).catch(() => {});
      await raw.hears('pair.nonce');
      if (lie.t === 'hello') raw.end();
      await stepIs(pc, 'failed');
      raw.end();
    }
    await nobody(pc);
  });
});

describe('a linked computer', () => {
  it('can say nothing that is not on the list, and has no way to decide, merge, push, change settings or read a sign-in', async () => {
    const pc = await startComputer('PC');
    const raw = await pairRaw(pc);
    const before = { settings: pc.app.store.read.settings(), machine: pc.app.store.read.machine(raw.id) };
    const last = pc.app.store.read.events(0, 1000).at(-1)!.seq;
    const codes = () => raw.heard.flatMap(message => (message.t === 'error' ? [message.code] : []));
    const inventions = ['approve', 'decideApproval', 'merge', 'push', 'updateSettings', 'settings', 'readAccount', 'setLending', 'rekey', 'constructor'];
    for (const t of inventions) raw.say({ t, id: 'x', body: {} });
    await eventually('the refusals', async () => codes().length === inventions.length);
    expect(codes()).toEqual(inventions.map(() => 'unknown'));
    // Of pairing, and with a field too many.
    raw.say({ t: 'pair.confirm' });
    raw.say({ t: 'offer', ...DEFAULT_LENDING, accounts: [], free: 0, lendsToOthers: false, lending: { mode: 'custom' } });
    raw.say({ t: 'ping', v: 2 });
    await eventually('three more', async () => codes().length === inventions.length + 3);
    expect(codes().slice(-3)).toEqual(['forbidden', 'invalid', 'version']);
    expect(raw.isClosed()).toBe(false);
    expect({ settings: pc.app.store.read.settings(), machine: pc.app.store.read.machine(raw.id) }).toEqual(before);
    expect(pc.app.store.read.events(last, 1000)).toEqual([]);

    // Somebody who goes on like this is cut off.
    for (let more = 0; more < 10; more++) raw.say({ t: 'merge' });
    await raw.closed;
  });

  it('reaches no job but its own, and cannot switch on what is not lent', async () => {
    const pc = await startComputer('PC');
    const [a, b] = [await pairRaw(pc, 'A'), await pairRaw(pc, 'B')];
    pc.app.store.tx(w => {
      w.createRemoteJob({ machineId: b.id, id: 'job-b', direction: 'in', projectId: 'p', taskId: 't', kind: 'check', epoch: 2, createdAt: 1 });
    });
    const job = { jobId: 'job-b', epoch: 2, seq: 1 };
    a.say({ t: 'check.stop', ...job });
    a.say({ t: 'check.stop', ...job, jobId: 'nobody' });
    await eventually('two answers', async () => a.heard.filter(({ t }) => t === 'job.gone').length === 2);
    expect(a.heard.filter(({ t }) => t === 'job.gone')).toMatchObject([{ jobId: 'job-b' }, { jobId: 'nobody' }]);
    expect(pc.app.store.read.remoteJob(b.id, 'job-b')).toMatchObject({ lastSeq: 0, endedAt: null });

    const errors = () => b.heard.flatMap(message => (message.t === 'error' ? [message.code] : []));
    // Here it is the main, so it can't answer as the helper.
    b.say({ t: 'commit.done', ...job, head: null });
    // An earlier run, then the right one (for a check, which has no turn), then the same again.
    b.say({ t: 'turn.stop', turnId: 'u', ...job, epoch: 1 });
    b.say({ t: 'turn.stop', turnId: 'u', ...job });
    b.say({ t: 'turn.stop', turnId: 'u', ...job });
    b.say({ t: 'merge' });
    await eventually('the last answer', async () => errors().length >= 3);
    expect(errors()).toEqual(['forbidden', 'forbidden', 'unknown']);
    expect(pc.app.store.read.remoteJob(b.id, 'job-b')?.lastSeq).toBe(1);

    const offer = { t: 'job.offer', jobId: 'n', epoch: 1, seq: 1, projectId: 'p', mainEpoch: 1, work: { kind: 'check' }, foreign: false, full: false };
    a.say(offer);
    expect(await a.hears('job.refused')).toMatchObject({ jobId: 'n', why: 'lending' });
    // What it says of its own lending changes nothing here.
    a.say({ t: 'offer', ...DEFAULT_LENDING, mode: 'custom', slots: 8, full: true, foreign: true, free: 8, lendsToOthers: false, accounts: [] });
    await eventually('the offer', async () => pc.app.store.read.machine(a.id)?.offer?.mode === 'custom');
    expect(pc.app.store.read.machine(a.id)?.lending).toEqual(DEFAULT_LENDING);
    expect(pc.app.store.read.machine(b.id)?.lending).toEqual(DEFAULT_LENDING);
    // Nothing that one of them hears has anything of the other.
    expect(JSON.stringify(a.heard)).not.toContain(b.id);
    expect(JSON.stringify(a.heard)).not.toMatch(/"name":"B"/);
  });

  it('cannot fill the log', async () => {
    const pc = await startComputer('PC');
    const raw = await pairRaw(pc);
    for (let i = 0; i < 200; i++) raw.say({ t: 'error', code: 'busy' });
    raw.say({ t: 'merge' });
    await raw.hears('error');
    expect(pc.log.filter(line => line.includes('did not accept')).length).toBeLessThanOrEqual(30);
  });

  it('loses its connection in the middle of a message when it is unlinked', async () => {
    const pc = await startComputer('PC');
    const raw = await pairRaw(pc);
    const frame = frameOf(LINK_FRAME.json, Buffer.from(JSON.stringify(helloOf('Renamed'))));
    raw.write(frame.subarray(0, 40));
    await pc.browser.call('unlinkMachine', { params: { id: raw.id } });
    raw.write(frame.subarray(40));
    await raw.closed;
    expect(pc.app.store.read.machine(raw.id)).toMatchObject({ name: 'Raw', revokedWhy: 'unlinked' });
  });

  it('is cut off for a frame that is too long, or of the wrong kind', async () => {
    const pc = await startComputer('PC');
    const header = (kind: number, length: number) => {
      const bytes = Buffer.alloc(5);
      bytes.writeUInt32BE(length, 0);
      bytes[4] = kind;
      return bytes;
    };
    for (const bytes of [header(LINK_FRAME.json, LINK_MAX_FRAME_BYTES + 1), header(LINK_FRAME.json, 0xffffffff), header(LINK_FRAME.binary, 10), header(9, 1)]) {
      const raw = await pairRaw(pc);
      raw.write(bytes);
      await raw.closed;
      await pc.browser.call('unlinkMachine', { params: { id: raw.id } });
    }
  });

  it('loses the link when its key is used by two at once', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    const thief = await dialRaw(await pc.address(), stolenKey(mac));
    thief.say(helloOf('Mac'));
    await thief.closed;
    expect((await pc.machine(mac)).state).toBe('key_copied');
    await eventually('the Mac to be cut off', async () => (await mac.machine(pc)).state !== 'connected');
    expect(pc.log.join('\n')).toContain('Someone may have copied the key of "Mac"');
    const again = await dialRaw(await pc.address(), stolenKey(mac));
    await again.closed;
    expect(again.heard.map(({ t }) => t)).toEqual(['unlink']);
  });

  it('loses the link also when another main uses its key with all that it has heard', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    const main = await pairRaw(mac, 'Other main');
    const { instance } = await main.hears('hello');
    const thief = await greetAs(pc, stolenKey(mac), 'Mac', { instance });
    await thief.closed;
    expect((await pc.machine(mac)).state).toBe('key_copied');
  });

  it('changes over to a new connection of the same computer without a warning', async () => {
    const pc = await startComputer('PC');
    const first = await pairRaw(pc);
    const second = await greetAs(pc, first.key, 'Raw');
    await first.closed;
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(second.isClosed()).toBe(false);
    expect((await pc.state()).machines[0]?.state).toBe('connected');
    expect(pc.log.join('\n')).not.toContain('copied');
  });

  it('is never paired again with a key that was copied, from either side and after a restart, but with a new one', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    const thief = await greetAs(pc, stolenKey(mac), 'Mac');
    await thief.closed;
    await eventually('the Mac to know', async () => (await mac.machine(pc)).state === 'unlinked');
    const old = await mac.id();
    const markOf = () => pc.app.store.read.machine(old)?.revokedWhy;
    await pc.browser.call('unlinkMachine', { params: { id: old } });
    for (const isRestarted of [false, true]) {
      if (isRestarted) await pc.restart();
      // The PC shows the code. Both hear why.
      await mac.browser.call('joinLink', { body: { address: await pc.address(), code: await codeOf(pc) } });
      for (const computer of [pc, mac]) expect(await stepIs(computer, 'failed'), computer.name).toMatchObject({ problem: 'key_copied' });
      // The PC types it. It says nothing at all to that key.
      await pc.browser.call('joinLink', { body: { address: await mac.address(), code: await codeOf(mac) } });
      expect(await stepIs(pc, 'failed')).toMatchObject({ problem: 'key_copied' });
      expect(await mac.pairing()).toMatchObject({ step: { state: 'waiting' } });
      await mac.browser.call('cancelLinkPairing');
      expect(markOf()).toBe('key_copied');
    }
    await mac.browser.call('renewLinkIdentity');
    await pair(pc, mac);
    expect(markOf()).toBe('key_copied');
    expect((await pc.state()).machines.map(({ state }) => state)).toEqual(['connected', 'key_copied']);
  });

  it('cannot put lines of its own into the log or the page with its version', async () => {
    const pc = await startComputer('PC');
    const raw = await pairRaw(pc);
    raw.end();
    const back = await greetAs(pc, raw.key, 'Raw', { version: '9\nwarn Forged' });
    expect(await back.hears('error')).toMatchObject({ code: 'invalid' });
    back.say({ t: 'projects', projects: [{ projectId: 'p', name: 'A\u202eB', mainEpoch: 1, roles: [] }] });
    const code = await codeOf(pc);
    const key = newKey();
    const stranger = await dialRaw(await pc.address(), key);
    stranger.say({ t: 'pair.commit', commitment: 'a'.repeat(64), codeProof: 'b'.repeat(64), name: 'x', version: '9\nwarn Forged', system: 'macos' });
    await stranger.closed;
    expect(await pc.pairing()).toMatchObject({ step: { state: 'waiting', code } });
    const all = pc.log.join('\n') + JSON.stringify(await pc.state()) + JSON.stringify(pc.app.store.read.events(0, 1000));
    expect(all).not.toMatch(/Forged|\u202e/);
  });

  it('gets nowhere at another computer that helps the same main', async () => {
    const [pc, mac, mini] = await Promise.all([startComputer('PC'), startComputer('Mac'), startComputer('Mini')]);
    await pair(pc, mac);
    await pair(pc, mini);
    const raw = await dialRaw(await mini.address(), stolenKey(mac));
    raw.say(helloOf('Mac'));
    await raw.closed;
    expect(raw.bytes()).toBe(0);
  });
});

describe('who may switch something on', () => {
  const LOCAL = (Object.keys(routes) as RouteName[]).filter(name => /^\/api\/(?:link|machines)/.test(routes[name].path) && name !== 'linkState');

  it('is this computer alone: no phone, no agent and no other computer', async () => {
    const pc = await startComputer('PC');
    const raw = await pairRaw(pc);
    expect(LOCAL.map(name => routes[name].access)).toEqual(LOCAL.map(() => 'local'));
    const phone = 'orc_d_phone-of-the-owner-0123456789012345';
    pc.app.store.tx(w => {
      w.saveSettings({ machine: { allowedHosts: ['pc.example.ts.net'] } });
      w.createDevice({ id: 'phone', name: 'Phone', kind: 'remote', tokenHash: hashToken(phone), createdAt: Date.now() });
    });
    const at = (host?: string, cookie?: string) => (name: RouteName) => {
      const { method, path } = routes[name];
      const address = host ?? `minion.localhost:${pc.app.port}`;
      return send(pc.app.port, { method, path: path.replace(/:\w+/g, raw.id), host: address, origin: `${host ? 'https' : 'http'}://${address}`, body: method === 'GET' ? undefined : {}, ...(cookie && { cookie }) });
    };
    const agent = newAgentToken();
    for (const name of LOCAL) {
      expect((await at(undefined, phone)(name)).status, name).toBe(403);
      expect((await at()(name)).status, name).toBe(401);
      expect((await at(undefined, agent)(name)).status, name).toBe(401);
    }
    expect((await send(pc.app.port, { method: 'POST', path: MCP_PATH, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).not.toBe(200);
    // What another device sees of it has neither an address nor a fingerprint.
    const seen = await at(undefined, phone)('linkState');
    expect(seen.json).toMatchObject({ local: null, machines: [{ id: raw.id }] });
    expect(seen.text).not.toContain(raw.key.pin);
    expect((await pc.state()).machines[0]?.lending.mode).toBe('off');
    // Neither list has anything for it.
    expect([...linkMessageNames, ...toolNames].filter(name => /lend|share|machine|link$/i.test(name) && name !== 'unlink')).toEqual([]);
  });

  it('keeps the key out of everything but its own file', async () => {
    const [pc, mac] = await two();
    const { code, number } = await pair(pc, mac);
    await pc.browser.call('renewLinkIdentity');
    for (const computer of [pc, mac]) {
      const { key } = stolenKey(computer);
      const middle = key.split('\n')[1]!;
      const all = [everythingStored(computer, ['link-identity.json']), computer.log.join('\n'), JSON.stringify(await computer.state()), JSON.stringify(await computer.pairing())].join('\n');
      for (const secret of [middle, 'PRIVATE KEY', code, `"${number}"`]) expect(all.includes(secret), computer.name).toBe(false);
    }
  });
});
