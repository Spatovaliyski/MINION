import { createHash, createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { OrcError, type Id } from '@orc/contracts';
import type { Core } from '../core.ts';
import { makeCertificate } from '../home/certificate.ts';
import { describeError } from '../log.ts';

const FILE = 'link-identity.json';
/** Nobody looks at the dates, but a certificate has to have some. */
const DAYS = 20 * 365;

const fileSchema = z.object({ key: z.string(), cert: z.string() });

/** What this computer proves itself with. Linked computers know the fingerprint of its key, and nothing else counts. */
export interface Identity {
  /** PEM, both. */
  key: string;
  cert: string;
  pin: string;
  id: Id;
}

/** SHA-256 of a public key (SPKI, DER) in hex. */
export const pinOf = (publicKey: Uint8Array): string => createHash('sha256').update(publicKey).digest('hex');
export const machineIdOf = (pin: string): Id => pin.slice(0, 32);

export interface Identities {
  /** Makes one the first time. Throws when there is one that can't be read: a new key would end every link, and that is up to the owner. */
  own(): Identity;
  /** Null before the first time, and while it can't be read. */
  known(): Identity | null;
  renew(): Identity;
}

export const createIdentities = ({ dataDir, clock, log }: Pick<Core, 'dataDir' | 'clock' | 'log'>): Identities => {
  const file = path.join(dataDir, FILE);
  let current: Identity | null = null;

  const identityOf = ({ key, cert }: { key: string; cert: string }): Identity => {
    const certificate = new X509Certificate(cert);
    if (!certificate.checkPrivateKey(createPrivateKey(key))) throw new Error('The key belongs to another certificate');
    const pin = pinOf(createPublicKey(key).export({ type: 'spki', format: 'der' }));
    return { key, cert, pin, id: machineIdOf(pin) };
  };

  const load = (): Identity | null => {
    if (current) return current;
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      return (current = identityOf(fileSchema.parse(JSON.parse(text))));
    } catch (error) {
      // Without the error itself: that of a JSON parser quotes the text it stopped at.
      log('warn', 'The key for linked computers is damaged', { kind: (error as Error).name });
      throw new OrcError('unavailable', 'The key of this computer is damaged. Make a new one, then pair your computers again');
    }
  };

  const renew = (): Identity => {
    // A general name: whoever connects is shown this certificate before anything is known of them.
    const made = makeCertificate(['minion-link'], clock(), { days: DAYS, isForLink: true });
    writeFileSync(`${file}.new`, JSON.stringify(made), { mode: 0o600 });
    renameSync(`${file}.new`, file);
    log('info', 'Made a new key for linked computers');
    return (current = identityOf(made));
  };

  return {
    own: () => load() ?? renew(),
    known: () => {
      try {
        return load();
      } catch (error) {
        log('warn', 'The key for linked computers could not be read', describeError(error));
        return null;
      }
    },
    renew,
  };
};
