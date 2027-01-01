import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINK_FIND_BYTES, LINK_FIND_GROUP, LINK_FIND_MAX, LINK_FIND_MS, LINK_FIND_PORT } from '@orc/contracts';
import { createFinder, type FindSocket } from './finding.ts';

type Member = { ip: string; port: number; hear(packet: Buffer, from: { address: string; port: number }): void; isClosed: boolean; inGroup: boolean; ttl: number };
type Packet = { from: string; to: string; port: number; text: string };

/** A network in memory, where somebody can have any address. */
const createLan = () => {
  const members: Member[] = [];
  const sent: Packet[] = [];
  let ports = 50_000;
  const send = (text: string, from: { address: string; port: number }, to: string, port: number): void => {
    sent.push({ from: from.address, to, port, text });
    for (const member of members) if (!member.isClosed && member.port === port && (to === LINK_FIND_GROUP ? member.inGroup : member.ip === to)) member.hear(Buffer.from(text), from);
  };
  const socketAt = (ip: string) => (): FindSocket => {
    const member: Member = { ip, port: 0, hear: () => {}, isClosed: false, inGroup: false, ttl: 128 };
    members.push(member);
    const socket = {
      on: (event: string, listener: (packet: Buffer, from: object) => void) => void (event === 'message' && (member.hear = listener)),
      bind: (port: number, _: string | undefined, ready: () => void) => {
        member.port = port || ++ports;
        ready();
      },
      addMembership: () => void (member.inGroup = true),
      setMulticastTTL: (ttl: number) => void (member.ttl = ttl),
      setMulticastInterface: () => {},
      send: (packet: Buffer, port: number, address: string) => send(packet.toString(), { address: ip, port: member.port }, address, port),
      close: () => void (member.isClosed = true),
    };
    return socket as unknown as FindSocket;
  };
  return { members, sent, send, open: () => members.filter(({ isClosed }) => !isClosed), socketAt };
};

let lan: ReturnType<typeof createLan>;
let now = 0;
const finderAt = (ip: string) => createFinder({ log: () => {}, clock: () => now, addresses: () => [{ address: ip, netmask: '255.255.255.0' }], newSocket: lan.socketAt(ip) });
const pass = (ms: number) => {
  now += ms;
  vi.advanceTimersByTime(ms);
};
const asking = (nonce = 'a'.repeat(32)) => JSON.stringify({ t: 'minion-find', v: 1, nonce }).padEnd(LINK_FIND_BYTES);

beforeEach(() => {
  vi.useFakeTimers();
  lan = createLan();
  now = 1_000_000;
});
afterEach(() => void vi.useRealTimers());

describe('looking for computers', () => {
  it('sends nothing before somebody clicks, and has no socket open', () => {
    const [pc, mac] = [finderAt('192.168.1.2'), finderAt('192.168.1.3')];
    expect(lan.open()).toEqual([]);
    pc.show({ name: 'PC', port: 4347 });
    pass(60_000);
    expect(lan.sent).toEqual([]);
    expect(lan.members.map(({ ttl }) => ttl)).toEqual([1]);

    expect(mac.look()).toEqual({ endsAt: now + LINK_FIND_MS, machines: [] });
    pass(10);
    expect(mac.found().machines).toEqual([{ name: 'PC', address: '192.168.1.2:4347' }]);
    pass(LINK_FIND_MS);
    expect(mac.found()).toEqual({ endsAt: null, machines: [{ name: 'PC', address: '192.168.1.2:4347' }] });
    expect(lan.open()).toHaveLength(1);
    pc.hide();
    expect(lan.open()).toEqual([]);
  });

  it('answers with a name and a port and nothing else, in a packet that is not larger', () => {
    finderAt('192.168.1.2').show({ name: 'PC', port: 4347 });
    lan.send(asking(), { address: '192.168.1.9', port: 7000 }, LINK_FIND_GROUP, LINK_FIND_PORT);
    const [, answer] = lan.sent;
    expect(answer).toMatchObject({ from: '192.168.1.2', to: '192.168.1.9', port: 7000 });
    expect(JSON.parse(answer!.text)).toEqual({ t: 'minion-here', v: 1, nonce: 'a'.repeat(32), name: 'PC', port: 4347 });
    expect(answer!.text.length).toBeLessThanOrEqual(LINK_FIND_BYTES);
  });

  it('answers neighbours only, and not all the time', () => {
    finderAt('192.168.1.2').show({ name: 'PC', port: 4347 });
    const answers = () => lan.sent.filter(({ from }) => from === '192.168.1.2').length;
    const ask = (address: string, text = asking()) => lan.send(text, { address, port: 7000 }, LINK_FIND_GROUP, LINK_FIND_PORT);
    for (const address of ['10.0.0.5', '203.0.113.9', '192.168.2.2']) ask(address);
    ask('192.168.1.9', '{"t":"minion-find"}');
    // Short ones would make this computer send more than it gets.
    ask('192.168.1.9', asking().trim());
    ask('192.168.1.9', `${asking()} `);
    expect(answers()).toBe(0);
    pass(1000);
    for (let i = 0; i < 10; i++) ask('192.168.1.9');
    expect(answers()).toBe(1);
    for (let i = 10; i < 30; i++) ask(`192.168.1.${i}`);
    expect(answers()).toBe(5);
    pass(1000);
    ask('192.168.1.9');
    expect(answers()).toBe(6);
  });

  it('shows all that have one name, keeps the first answer of each, and never more than it can show', () => {
    const mac = finderAt('192.168.1.3');
    mac.look();
    pass(10);
    const { nonce } = JSON.parse(lan.sent[0]!.text) as { nonce: string };
    const { port } = lan.members[0]!;
    const answer = (address: string, more: object = {}) =>
      lan.send(JSON.stringify({ t: 'minion-here', v: 1, nonce, name: 'PC', port: 4347, ...more }), { address, port: LINK_FIND_PORT }, '192.168.1.3', port);
    answer('192.168.1.2');
    answer('192.168.1.66');
    answer('192.168.1.2', { port: 6666 });
    answer('192.168.1.5', { nonce: 'b'.repeat(32) });
    answer('192.168.1.5', { port: 80 });
    answer('192.168.1.5', { code: 'ABCD' });
    answer('192.168.1.5', { name: 'PC\u202e' });
    answer('10.0.0.1');
    expect(mac.found().machines).toEqual([
      { name: 'PC', address: '192.168.1.2:4347' },
      { name: 'PC', address: '192.168.1.66:4347' },
    ]);
    for (let i = 100; i < 200; i++) answer(`192.168.1.${i}`);
    expect(mac.found().machines).toHaveLength(LINK_FIND_MAX);
    mac.stop();
    expect([mac.found().machines, lan.open()]).toEqual([[], []]);
  });
});
