import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { homeAddresses, homeName, isNeighbour } from './networks.ts';

const at = (address: string, o: Partial<NetworkInterfaceInfo> = {}) => [{ address, netmask: '255.255.255.0', family: 'IPv4', mac: 'd8:5e:d3:00:00:01', internal: false, cidr: null, ...o } as NetworkInterfaceInfo];

describe('homeAddresses', () => {
  it('takes the ranges of home networks only', () => {
    const found = homeAddresses({
      Ethernet: at('192.168.1.20'),
      Wifi: at('10.0.0.5'),
      Other: at('172.31.0.1'),
      Loopback: at('127.0.0.1', { internal: true }),
      Internet: at('203.0.113.9'),
      Tailscale: at('100.100.1.2'),
      Unconfigured: at('169.254.3.3'),
      Six: at('fd00::1', { family: 'IPv6' } as never),
      'vEthernet (WSL)': at('172.20.0.1'),
      'vEthernet (Default Switch)': at('172.21.0.1'),
      docker0: at('172.17.0.1'),
    });
    expect(found.map(({ address }) => address)).toEqual(['192.168.1.20', '10.0.0.5', '172.31.0.1']);
  });
});

describe('homeAddresses with other adapters', () => {
  it('finds the real address on a switch that virtual machines share', () => {
    expect(homeAddresses({ 'vEthernet (External Switch)': at('192.168.1.20') })).toHaveLength(1);
  });

  it.each([
    ['OpenVPN TAP-Windows6', {}],
    ['wg0', {}],
    ['utun3', {}],
    ['ZeroTier One [abc]', {}],
    ['Ethernet 3', { mac: '00:ff:12:34:56:78' }],
    ['My tunnel', { mac: '00:00:00:00:00:00' }],
  ])('leaves out the VPN "%s"', (name, o) => {
    expect(homeAddresses({ [name]: at('10.8.0.6', o) })).toEqual([]);
  });
});

describe('isNeighbour', () => {
  const own = [{ address: '192.168.1.20', netmask: '255.255.255.0' }];
  it.each([
    ['192.168.1.20', '192.168.1.77', true],
    ['192.168.1.20', '192.168.1.20', true],
    ['192.168.1.20', '192.168.2.77', false],
    ['192.168.1.20', '203.0.113.9', false],
    ['127.0.0.1', '127.0.0.1', false],
    ['192.168.1.20', undefined, false],
    ['192.168.1.20', 'fe80::1', false],
  ])('%s reached from %s: %s', (mine, other, expected) => {
    expect(isNeighbour(mine, other, own)).toBe(expected);
  });
});

describe('homeName', () => {
  it.each([
    ['DESKTOP-ABC', 'desktop-abc.local'],
    ['Macbook.local', 'macbook.local'],
    ['pc.fritz.box', 'pc.local'],
    ['Tëst PC', null],
    ['', null],
  ])('%s becomes %s', (computer, expected) => {
    expect(homeName(computer)).toBe(expected);
  });
});
