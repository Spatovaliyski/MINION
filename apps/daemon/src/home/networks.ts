import { networkInterfaces } from 'node:os';

export interface HomeAddress {
  address: string;
  netmask: string;
}

/**
 * Networks that exist only inside this PC, for virtual machines and containers. Not every
 * "vEthernet": with a switch that virtual machines share, that is where the PC's real address is.
 */
const VIRTUAL = /vethernet \((?:default switch|wsl|nat|docker)|virtualbox|vmware|docker|^br-|^veth(?!ernet)|^virbr/i;
/** The others in a VPN are not at home, even though their addresses look the same. */
const TUNNEL = /vpn|wireguard|wintun|zerotier|tailscale|hamachi|nordlynx|anyconnect|forti|^(?:tap|tun|utun|wg|ppp|ipsec)\d*$|\b(?:tap|tun)\b/i;
/** No hardware address at all, or one that TAP and Cisco adapters make up. Their names are often just "Ethernet 3". */
const TUNNEL_MAC = /^(?:00:00:00:00:00:00|00:ff:|00:05:9a:3c:)/i;

const asNumber = (address: string): number => address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
const isInside = (address: string, network: string, prefix: number): boolean => {
  const size = 2 ** (32 - prefix);
  return Math.floor(asNumber(address) / size) === Math.floor(asNumber(network) / size);
};

/** The ranges that routers give out at home. An address of the open internet never counts. */
const isPrivate = (address: string): boolean => isInside(address, '10.0.0.0', 8) || isInside(address, '172.16.0.0', 12) || isInside(address, '192.168.0.0', 16);

/** What this PC is called in its home networks right now. */
export const homeAddresses = (interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): HomeAddress[] =>
  Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name) && !TUNNEL.test(name))
    .flatMap(([, entries = []]) => entries)
    .filter(({ family, internal, address, mac }) => family === 'IPv4' && !internal && isPrivate(address) && !TUNNEL_MAC.test(mac))
    .map(({ address, netmask }) => ({ address, netmask }));

/** Whether both ends of a connection are in the same network: a visitor through the router's open port isn't. */
export const isNeighbour = (own: string | undefined, other: string | undefined, addresses: readonly HomeAddress[]): boolean => {
  const mine = addresses.find(({ address }) => address === own);
  if (!mine || !other || !/^\d+(?:\.\d+){3}$/.test(other)) return false;
  const size = 2 ** 32 - asNumber(mine.netmask);
  return Math.floor(asNumber(other) / size) === Math.floor(asNumber(mine.address) / size);
};

/** The range that Tailscale gives out. Some internet providers use it too, so the number alone proves nothing. */
export const isTailnetRange = (address: string): boolean => /^\d+(?:\.\d+){3}$/.test(address) && isInside(address, '100.64.0.0', 10);

/** The name that Windows, macOS and most Linux PCs find without any server. Null when this PC's name can't be one. */
export const homeName = (computer: string): string | null => {
  const label = computer.toLowerCase().split('.')[0]!;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? `${label}.local` : null;
};
