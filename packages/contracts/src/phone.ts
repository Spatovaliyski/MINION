import { z } from 'zod';
import { msSchema } from './common.ts';

/**
 * Whether a phone can reach this PC from anywhere. `on` only after a request to the public
 * address has come back through the private network to this same daemon. Every other state
 * names the one thing that is missing.
 */
export const phoneAccessSchema = z.object({
  state: z.enum([
    'off',
    /** Tailscale isn't installed. */
    'not_installed',
    /** Installed, but not running or not signed in. */
    'signed_out',
    /** The network doesn't allow HTTPS names yet. `actionUrl` is the page that turns it on. */
    'needs_https',
    /** The address already leads to another program. We never replace that. */
    'route_taken',
    'checking',
    'on',
    'failed',
  ]),
  /** The name the phone opens, such as `pc.example.ts.net`. */
  host: z.string().nullable(),
  /** Readable, for `failed` and `route_taken`. */
  note: z.string().nullable(),
  actionUrl: z.url().nullable(),
  checkedAt: msSchema.nullable(),
});
export type PhoneAccess = z.infer<typeof phoneAccessSchema>;
