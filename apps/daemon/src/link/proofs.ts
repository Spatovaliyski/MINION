import { createHash, createHmac, hkdfSync, randomInt, timingSafeEqual } from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import { TYPED_CODE_ALPHABET } from '@orc/contracts';

/**
 * What two computers prove to each other while they pair. Somebody between them has two connections, each with a key of
 * their own. So everything is bound to both keys and to the connection, and then differs on the two sides.
 */

const sha256 = (...parts: (string | Buffer)[]): Buffer => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();
const hmac = (code: string, ...parts: (string | Buffer)[]): string => parts.reduce((mac, part) => mac.update(part), createHmac('sha256', code)).digest('hex');
const raw = (hex: string): Buffer => Buffer.from(hex, 'hex');

/** 80 bits: whoever answers the one that types it gets something to try codes against, for as long as they like. */
export const newLinkCode = (): string => {
  const four = () => Array.from({ length: 4 }, () => TYPED_CODE_ALPHABET[randomInt(TYPED_CODE_ALPHABET.length)]).join('');
  return [four(), four(), four(), four()].join('-');
};

/** The same on both ends of one connection, and on no other. */
export const bindingOf = (socket: TLSSocket): Buffer => socket.exportKeyingMaterial(32, 'minion-link-pair', Buffer.alloc(0));

/** `A` shows the code, `B` types it. Keys and nonces are hex. */
export interface Exchange {
  binding: Buffer;
  pinA: string;
  pinB: string;
}

/** Before the other nonce is known, so that nobody can look for one that leads to a wanted number. */
export const commitmentOf = (nonceB: string, pinB: string): string => sha256('minion-link-commit', raw(nonceB), raw(pinB)).toString('hex');

export const codeProofOf = (code: string, { pinA, pinB, binding }: Exchange): string => hmac(code, 'minion-link-B0', raw(pinA), raw(pinB), binding);

export interface Side {
  nonce: string;
  name: string;
  version: string;
}
/** Everything that was said. Both have to have seen the same. */
export const transcriptOf = ({ pinA, pinB, binding }: Exchange, a: Side, b: Side): Buffer =>
  sha256('minion-link-1', raw(pinA), raw(pinB), raw(a.nonce), raw(b.nonce), binding, sha256(a.name), sha256(b.name), sha256(a.version), sha256(b.version));

export const proofOf = (code: string, side: 'A' | 'B', transcript: Buffer): string => hmac(code, side, transcript);

export const numberOf = (transcript: Buffer): string => {
  const bytes = Buffer.from(hkdfSync('sha256', transcript, '', 'sas', 16)).toString('hex');
  return String(BigInt(`0x${bytes}`) % 1_000_000n).padStart(6, '0');
};

/** Both in hex or both digits. Takes equally long wherever they differ. */
export const isSame = (one: string, other: string): boolean => timingSafeEqual(sha256(one), sha256(other));
