import { z } from 'zod';
import { msSchema } from './common.ts';

/**
 * Whether other PCs in the home network can reach this one directly, without a service in between.
 * Only over HTTPS with a certificate of our own, which each of those PCs has to trust once.
 */
export const homeNetworkSchema = z.object({
  state: z.enum([
    'off',
    /** For a moment, also while the certificate is replaced. */
    'opening',
    'on',
    /** On, but this PC is in no home network right now. */
    'no_network',
    /** The certificate has expired, is damaged, or names nothing that leads here any more. Only the owner makes a new one. */
    'needs_certificate',
    'failed',
  ]),
  /** What to open there, the best one first: the name stays the same when the router gives out new numbers. */
  addresses: z.array(z.url()),
  port: z.number().int(),
  /** The name and numbers this PC has now, but not when the certificate was made. They only work after making a new one. */
  uncovered: z.array(z.string()),
  /** Readable, for `failed`. */
  note: z.string().nullable(),
  /** Null until it was turned on once. */
  certificate: z
    .object({
      /** What Windows and macOS show when somebody trusts it. Upper-case, in pairs with colons. */
      sha1: z.string(),
      sha256: z.string(),
      expiresAt: msSchema,
    })
    .nullable(),
});
export type HomeNetwork = z.infer<typeof homeNetworkSchema>;

/** Where every door that knows it hands out the certificate, without its key. It is no secret. */
export const HOME_CERTIFICATE_PATH = '/minion.cer';

/** Without the letters and digits that look alike. */
export const TYPED_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A one-time code short enough to type. It works only through the home network. */
export const typedCodeSchema = z.string().regex(new RegExp(`^[${TYPED_CODE_ALPHABET}]{4}-[${TYPED_CODE_ALPHABET}]{4}$`), 'Not a valid code');

export const homePairingSchema = z.object({ code: typedCodeSchema, expiresAt: msSchema });
export type HomePairing = z.infer<typeof homePairingSchema>;
