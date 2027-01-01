import { networkInterfaces } from 'node:os';
import type { Log } from '@orc/contracts';
import { homeAddresses, isNeighbour, isTailnetRange, type HomeAddress } from '../home/networks.ts';
import { describeError } from '../log.ts';

export interface ReachParts {
  log: Log;
  /** In the home network. */
  addresses?(): HomeAddress[];
  /** What Tailscale says this computer's addresses are. Asked only when there is one that could be from it. */
  tailnet(): Promise<string[]>;
  /** Whether this computer has an address in the range of Tailscale. */
  hasTailnetRange?(): boolean;
}

export interface Reach {
  /** Asks Tailscale again, when there can be something to ask. */
  refresh(): Promise<void>;
  home(): HomeAddress[];
  /** All numbers that other computers can use, those at home first. */
  own(): string[];
  /** Whether both ends of a connection are in the home network or in the owner's Tailscale network. */
  allows(local: string | undefined, remote: string | undefined): boolean;
}

const hasRange = (): boolean =>
  Object.values(networkInterfaces())
    .flatMap((entries = []) => entries)
    .some(({ family, address }) => family === 'IPv4' && isTailnetRange(address));

/** Where other computers can be. Anywhere else isn't even talked to, in either direction. */
export const createReach = ({ log, addresses: home = homeAddresses, tailnet, hasTailnetRange = hasRange }: ReachParts): Reach => {
  let fromTailscale: string[] = [];
  return {
    refresh: async () => {
      try {
        fromTailscale = hasTailnetRange() ? await tailnet() : [];
      } catch (error) {
        fromTailscale = [];
        log('warn', 'Could not ask Tailscale for the addresses of this computer', describeError(error));
      }
    },
    home,
    own: () => [...new Set([...home().map(({ address }) => address), ...fromTailscale])],
    allows: (local, remote) =>
      isNeighbour(local, remote, home()) || (local !== undefined && remote !== undefined && fromTailscale.includes(local) && isTailnetRange(remote)),
  };
};
