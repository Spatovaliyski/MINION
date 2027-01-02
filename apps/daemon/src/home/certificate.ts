import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { isIPv4 } from 'node:net';
import type { Ms } from '@orc/contracts';

const DAY_MS = 24 * 3600 * 1000;
/** Apple refuses certificates that are valid for more than 825 days, also ones the owner trusts. */
const VALID_DAYS = 820;
/** The clock of the other PC may be a little behind. */
const BACKDATED_DAYS = 1;

// Node can read certificates, but not make them. This writes the few parts of the format (DER) that one needs.
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const content = Buffer.concat(parts);
  const { length } = content;
  const size = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), content]);
};
const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const octets = (content: Buffer) => der(0x04, content);
const bits = (content: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), content);
const id = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const TRUE = der(0x01, Buffer.from([0xff]));

const ECDSA_WITH_SHA256 = sequence(id('2a8648ce3d040302'));
const COMMON_NAME = id('550403');
const SERVER_AUTH = id('2b06010505070301');
const CLIENT_AUTH = id('2b06010505070302');
const EXTENSIONS = { subjectKey: id('551d0e'), keyUsage: id('551d0f'), subjectNames: id('551d11'), constraints: id('551d13'), purpose: id('551d25') };

/** Two digits for the year are what the format wants until 2050, and four from then on. */
const time = (at: Ms) => {
  const digits = `${new Date(at).toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`;
  return digits < '2050' ? der(0x17, Buffer.from(digits.slice(2))) : der(0x18, Buffer.from(digits));
};
const extension = (name: Buffer, content: Buffer, isCritical = false) => sequence(name, ...(isCritical ? [TRUE] : []), octets(content));
const subjectName = (name: string) => (isIPv4(name) ? der(0x87, Buffer.from(name.split('.').map(Number))) : der(0x82, Buffer.from(name)));

export interface HomeCertificate {
  /** PEM, both. The key never leaves the data folder. */
  key: string;
  cert: string;
}

/**
 * A certificate that vouches for these names only. It is no authority: whoever steals its key can
 * pretend to be this app, but not a bank, on the PCs that trust it.
 * `isForLink`: for both ends of a connection between two MINIONs, which go by the key alone and never look at the dates.
 */
export const makeCertificate = (names: readonly string[], now: Ms, { days = VALID_DAYS, isForLink = false } = {}): HomeCertificate => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const title = sequence(der(0x31, sequence(COMMON_NAME, der(0x0c, Buffer.from(`MINION on ${names[0] ?? 'this computer'}`)))));
  // Positive and without a leading zero, as the format asks.
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;

  const content = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_WITH_SHA256,
    title,
    sequence(time(now - BACKDATED_DAYS * DAY_MS), time(now + (days - BACKDATED_DAYS) * DAY_MS)),
    title,
    spki,
    der(
      0xa3,
      sequence(
        extension(EXTENSIONS.constraints, sequence(), true),
        extension(EXTENSIONS.keyUsage, bits(Buffer.from([0x80]), 7), true),
        extension(EXTENSIONS.purpose, sequence(SERVER_AUTH, ...(isForLink ? [CLIENT_AUTH] : []))),
        extension(EXTENSIONS.subjectNames, sequence(...names.map(subjectName))),
        extension(EXTENSIONS.subjectKey, octets(createHash('sha1').update(spki).digest())),
      ),
    ),
  );
  const whole = sequence(content, ECDSA_WITH_SHA256, bits(sign('sha256', content, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: new X509Certificate(whole).toString() };
};

export interface CertificateFacts {
  names: string[];
  sha1: string;
  sha256: string;
  expiresAt: Ms;
  /** The file for the other PCs, without the key. */
  file: Buffer;
}

/** Throws for anything that isn't a certificate. */
export const readCertificate = (cert: string): CertificateFacts => {
  const { subjectAltName = '', fingerprint, fingerprint256, validTo, raw } = new X509Certificate(cert);
  return {
    names: subjectAltName.split(', ').map(name => name.replace(/^(?:DNS|IP Address):/, '')),
    sha1: fingerprint,
    sha256: fingerprint256,
    expiresAt: Date.parse(validTo),
    file: raw,
  };
};
