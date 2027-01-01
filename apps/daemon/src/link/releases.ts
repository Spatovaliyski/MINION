import { createPublicKey, sign, verify } from 'node:crypto';
import { type HandoverRelease, type Id, type Reader, type ReleaseRecord } from '@orc/contracts';
import type { Core } from '../core.ts';
import { pinOf, type Identities } from './identity.ts';

/** As many as one message holds. */
const MAX_SENT = 50;

/** So many changes of the main nobody can have missed. A number without end would leave no room for the next one. */
export const MAX_STEPS = 1_000_000;

/** What is signed. In JSON, so that the end of one part can't be read as the beginning of the next. */
const textOf = ({ handoverId, projectId, epoch, digest }: Omit<HandoverRelease, 'signature'>, oldPin: string, newPin: string): Buffer =>
  Buffer.from(JSON.stringify(['minion-handover-1', handoverId, projectId, oldPin, newPin, epoch, digest]));

const pinOfKey = (publicKey: string): string => pinOf(Buffer.from(publicKey, 'base64'));

const isSignedBy = (release: HandoverRelease, publicKey: string, newPin: string): boolean => {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    return verify('sha256', textOf(release, pinOfKey(publicKey), newPin), key, Buffer.from(release.signature, 'base64'));
  } catch {
    return false;
  }
};

/** One whose signature was checked, or that this computer made. */
export interface ProvenRelease extends ReleaseRecord {
  oldKey: string;
  newPin: string;
}

/** The signed steps from one main of a project to the next. They prove who is main, and grant nothing. */
export interface Releases {
  /** Made by this computer, for the one with this pin. To be stored in the transaction in which it gives the project up. */
  sign(release: Omit<HandoverRelease, 'signature'>, newPin: string): ProvenRelease;
  /** That this computer is the main because its owner says so. It counts for others only as a claim, see `mains.ts`. */
  signOwn(release: Omit<HandoverRelease, 'signature'>): ProvenRelease;
  /** One that a linked computer signed for this one. Null for any other. */
  toHere(from: Id, release: HandoverRelease): ProvenRelease | null;
  /**
   * The end of a claim as far as it can be checked, the oldest first: its last step leads to `pin`, and each was signed by whoever the one
   * before led to. Empty when not even the last one can be checked.
   */
  check(projectId: Id, releases: readonly HandoverRelease[], pin: string): ProvenRelease[];
  /** What this computer can show for being the main, the oldest first. */
  own(read: Reader, projectId: Id): ReleaseRecord[];
  /** The pins that this computer has or had. */
  isOwn(read: Reader, projectId: Id, pin: string): boolean;
  signerOf(release: Pick<ReleaseRecord, 'oldKey'>): string | null;
  /** Whether the computer with this key has signed it, for one whose signer nobody here could name. */
  isBy(release: ReleaseRecord, publicKey: string): boolean;
}

export const bodyOf = ({ handoverId, projectId, epoch, digest, signature }: HandoverRelease): HandoverRelease => ({ handoverId, projectId, epoch, digest, signature });

export const createReleases = ({ store, clock }: Pick<Core, 'store' | 'clock'>, identities: Pick<Identities, 'own' | 'known'>): Releases => {
  const ownKey = (): string | null => {
    const identity = identities.known();
    return identity && createPublicKey(identity.key).export({ type: 'spki', format: 'der' }).toString('base64');
  };
  const signerOf: Releases['signerOf'] = ({ oldKey }) => (oldKey === null ? null : pinOfKey(oldKey));
  const proven = (release: HandoverRelease, oldKey: string, newPin: string): ProvenRelease => ({ ...bodyOf(release), oldKey, newPin, createdAt: clock() });

  const signFor: Releases['sign'] = (release, newPin) => {
    const { key, pin } = identities.own();
    const signature = sign('sha256', textOf(release, pin, newPin), key).toString('base64');
    return proven({ ...release, signature }, ownKey()!, newPin);
  };

  return {
    sign: signFor,
    signOwn: release => signFor(release, identities.own().pin),
    toHere: (from, release) => {
      const pin = identities.known()?.pin;
      const publicKey = store.read.machine(from)?.publicKey;
      return pin !== undefined && publicKey !== undefined && isSignedBy(release, publicKey, pin) ? proven(release, publicKey, pin) : null;
    },
    check: (projectId, releases, pin) => {
      // Also of computers that are no longer linked, and keys that somebody had before.
      const own = ownKey();
      const keys = new Set([...(own === null ? [] : [own]), ...store.read.machines().map(({ publicKey }) => publicKey), ...store.read.releases(projectId).flatMap(({ oldKey }) => oldKey ?? [])]);
      const found: ProvenRelease[] = [];
      let newPin = pin;
      let before = Infinity;
      for (const release of releases.toReversed()) {
        if (release.projectId !== projectId || release.epoch >= before) break;
        const signer = [...keys].find(key => isSignedBy(release, key, newPin));
        if (signer === undefined) break;
        found.unshift(proven(release, signer, newPin));
        newPin = pinOfKey(signer);
        before = release.epoch;
      }
      return found;
    },
    own: (read, projectId) => {
      const all = read.releases(projectId);
      const pin = identities.known()?.pin;
      const chain: ReleaseRecord[] = [];
      let next = all.findLast(({ newPin }) => newPin === pin);
      while (next) {
        const { epoch } = next;
        chain.unshift(next);
        const signer = signerOf(next);
        // From here back nobody here knows who signed. Whoever gets it may know.
        if (signer === null) return [...all.filter(release => release.epoch < epoch && release.newPin === null), ...chain].slice(-MAX_SENT);
        next = all.findLast(release => release.newPin === signer && release.epoch < epoch);
      }
      return chain.slice(-MAX_SENT);
    },
    isOwn: (read, projectId, pin) => {
      if (identities.known()?.pin === pin) return true;
      const handovers = read.handovers({ projectId });
      return read.releases(projectId).some(release => {
        // Kept for others to check. Nobody here knows who signed it, so it proves nothing about this computer.
        if (release.oldKey === null) return false;
        const direction = handovers.find(({ id }) => id === release.handoverId)?.direction;
        return (direction === 'out' && signerOf(release) === pin) || (direction === 'in' && release.newPin === pin);
      });
    },
    signerOf,
    isBy: (release, publicKey) => release.newPin !== null && isSignedBy(release, publicKey, release.newPin),
  };
};
