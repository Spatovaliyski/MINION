import { z } from 'zod';
import { APP_SLUG } from './app.ts';
import { idSchema, msSchema } from './common.ts';

/**
 * Who may use a route.
 * public: anyone who can reach the daemon. device: any paired device.
 * local: only the PC itself, see `mayUse`.
 */
export type RouteAccess = 'public' | 'device' | 'local';

export const deviceKindSchema = z.enum(['local', 'remote']);
export type DeviceKind = z.infer<typeof deviceKindSchema>;

/** The kind comes from the one-time code, never from the request, and never changes. */
export const deviceViewSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: deviceKindSchema,
  createdAt: msSchema,
  lastSeenAt: msSchema,
  revokedAt: msSchema.nullable(),
});
export type DeviceView = z.infer<typeof deviceViewSchema>;

/**
 * Holds the device token: HttpOnly, SameSite=Strict, Path=/, Max-Age, and Secure over HTTPS.
 * Only a hash of the token is stored, and it never appears in a body, URL or log.
 */
export const DEVICE_COOKIE = 'orc_device';
/** Browsers share cookies between the ports of one host, so a demo beside the real app needs its own. */
export const deviceCookie = (port: number): string => `${DEVICE_COOKIE}_${port}`;

/**
 * The PC opens the app under its own name, because cookies ignore ports: on plain
 * `localhost` every test server an agent starts would receive the device token.
 */
export const LOCAL_HOST_NAME = `${APP_SLUG}.localhost`;

/** A name another device uses to reach the daemon, optionally with a port. Lower-case, no scheme. */
export const allowedHostSchema = z
  .string()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?(?::\d{1,5})?$/, 'Enter a host name such as pc.example.ts.net')
  .refine(host => !/\.localhost(?::\d+)?$/.test(host), 'Local names are always allowed and stay separate');

/**
 * Decides where a request came in, by the name it was sent to. The remote IP says nothing:
 * a private-network proxy such as Tailscale Serve also connects from loopback.
 * Remote access also has a port of its own, so a request that a proxy sends there can never
 * count as local, whatever name it carries.
 * Null means the host isn't allowed and the request must be refused with 403.
 * Used for everything except the agents' own route, see `isMcpRequest`.
 */
export const classifyHost = (hostHeader: string | undefined, allowedHosts: readonly string[], listener: DeviceKind = 'local'): DeviceKind | null => {
  const host = hostHeader?.toLowerCase();
  if (!host) return null;
  if (host.replace(/:\d+$/, '') === LOCAL_HOST_NAME) return listener === 'local' ? 'local' : null;
  return allowedHosts.includes(host) ? 'remote' : null;
};

/**
 * The only Origin accepted for a request to this host. Required on sockets and on every
 * request that changes something; checked whenever present elsewhere.
 */
export const expectedOrigin = (hostHeader: string, arrivedAt: DeviceKind): string =>
  `${arrivedAt === 'local' ? 'http' : 'https'}://${hostHeader.toLowerCase()}`;

/**
 * `local` needs both: a device paired on the PC and the local host name. A stolen local
 * cookie sent through the public name is refused, and so is a phone that claims the local name.
 */
export const mayUse = (
  access: RouteAccess,
  device: Pick<DeviceView, 'kind' | 'revokedAt'> | null,
  arrivedAt: DeviceKind,
): boolean => {
  if (access === 'public') return true;
  if (!device || device.revokedAt !== null) return false;
  return access === 'device' || (device.kind === 'local' && arrivedAt === 'local');
};

/** `local` codes may only be redeemed under the local host name. */
export const oneTimeCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'Not a valid code');

export const pairingSchema = z.object({
  code: oneTimeCodeSchema,
  /**
   * `https://<host>/pair#code=<code>`: the fragment keeps the code out of server and proxy logs.
   * On the PC the daemon opens the same page with a local code: `http://<LOCAL_HOST_NAME>:<port>/pair#code=...`.
   */
  url: z.url(),
  expiresAt: msSchema,
});
export type Pairing = z.infer<typeof pairingSchema>;
