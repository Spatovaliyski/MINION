import {
  ONE_TIME_CODE_TTL_MS,
  OrcError,
  TYPED_CODE_TTL_MS,
  type DeviceRecord,
  type DeviceView,
  type HomePairing,
  type Id,
  type Ms,
  type Pairing,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import { theDevice, type Door, type Handlers, type Visitor } from '../http/routes.ts';
import { hashToken, newDeviceToken, newOneTimeCode, newTypedCode } from './tokens.ts';

const FAILURES_ALLOWED = 10;
/** At a whole door, however many devices take part. Still hopeless against a typed code. */
const FAILURES_ALLOWED_IN_ALL = 1000;
const FAILURE_WINDOW_MS = 60_000;
/** "Last seen" is for people. Writing it on every request would keep the disk busy for nothing. */
const TOUCH_EVERY_MS = 60_000;

interface Code {
  hash: string;
  expiresAt: Ms;
}

const viewOf = ({ id, name, kind, createdAt, lastSeenAt, revokedAt }: DeviceRecord): DeviceView => ({
  id,
  name,
  kind,
  createdAt,
  lastSeenAt,
  revokedAt,
});

export interface Devices {
  /** For the browser on this PC. Replaces an unused earlier one. */
  newLocalCode(): string;
  /** To type on another PC in the home network. Replaces an unused earlier one. */
  newHomeCode(): HomePairing;
  /** The device this token belongs to, unless it was revoked. Notes that it was seen. */
  find(token: string | null): DeviceRecord | null;
  handlers: Handlers;
}

export const createDevices = ({ store, clock, newId }: Core): Devices => {
  /** In memory only: a restart makes every open code worthless. One per door, as a new one replaces the last. */
  const codes = new Map<Door, Code>();
  const failures = new Map<Door, { address: string; at: Ms }[]>();

  const issue = (door: Door): { code: string; expiresAt: Ms } => {
    const isTyped = door === 'home';
    const code = isTyped ? newTypedCode() : newOneTimeCode();
    const expiresAt = clock() + (isTyped ? TYPED_CODE_TTL_MS : ONE_TIME_CODE_TTL_MS);
    codes.set(door, { hash: hashToken(code), expiresAt });
    return { code, expiresAt };
  };

  /**
   * A code only works where it was made for. A local one sent through the public name was
   * stolen, and a remote one redeemed on the PC would take the PC's own rights away.
   */
  const redeem = (code: string, { door, address }: Visitor): void => {
    const now = clock();
    // Counted per door, so that nobody on the network can lock out the PC itself, and per
    // address, so that one device in the home network can't keep the others from pairing.
    const recent = (failures.get(door) ?? []).filter(({ at }) => at > now - FAILURE_WINDOW_MS);
    const isBlocked = recent.length >= FAILURES_ALLOWED_IN_ALL || recent.filter(row => row.address === address).length >= FAILURES_ALLOWED;
    if (isBlocked) throw new OrcError('too_many_requests', 'Too many attempts. Wait a minute, then use a new code');
    const known = codes.get(door);
    if (known?.hash !== hashToken(code) || known.expiresAt <= now) {
      failures.set(door, [...recent, { address, at: now }]);
      throw new OrcError('expired', 'This code has expired or was already used');
    }
    codes.delete(door);
  };

  const find = (token: string | null): DeviceRecord | null => {
    if (!token) return null;
    const device = store.read.deviceByTokenHash(hashToken(token));
    const now = clock();
    if (device && now - device.lastSeenAt >= TOUCH_EVERY_MS) store.tx(w => w.touchDevice(device.id, now));
    return device;
  };

  const revoke = (id: Id): void => {
    const at = clock();
    store.tx(w => {
      if (w.revokeDevice(id, at)) w.emit({ type: 'device.revoked', payload: { deviceId: id }, projectId: null, at });
    });
  };

  return {
    newLocalCode: () => issue('pc').code,
    newHomeCode: () => issue('home'),
    find,
    handlers: {
      exchangeCode: ({ body }, visitor) => {
        redeem(body.code, visitor);
        // The PC gets a new link at every start. That must not add the same browser again each time.
        const known = find(visitor.token);
        if (known?.kind === visitor.arrivedAt) {
          visitor.setToken(visitor.token);
          return { device: viewOf(known) };
        }
        const token = newDeviceToken();
        const at = clock();
        const device = store.tx(w => {
          const id = newId();
          w.createDevice({ id, name: body.name, kind: visitor.arrivedAt, tokenHash: hashToken(token), createdAt: at });
          const view = viewOf(need(w.device(id), 'device'));
          w.emit({ type: 'device.paired', payload: { device: view }, projectId: null, at });
          return view;
        });
        visitor.setToken(token);
        return { device };
      },
      me: (_, visitor) => {
        const device = theDevice(visitor);
        return { device: viewOf(device), local: device.kind === 'local' && visitor.arrivedAt === 'local' };
      },
      signOut: (_, visitor) => {
        revoke(theDevice(visitor).id);
        visitor.setToken(null);
        return { ok: true };
      },
      createPairing: ({ body: { host } }): Pairing => {
        if (!store.read.settings().machine.allowedHosts.includes(host)) {
          throw new OrcError('rule_broken', 'Add this address to the allowed hosts first');
        }
        const { code, expiresAt } = issue('phone');
        return { code, url: `https://${host}/pair#code=${code}`, expiresAt };
      },
      cancelPairing: () => {
        codes.delete('phone');
        return { ok: true };
      },
      cancelHomePairing: () => {
        codes.delete('home');
        return { ok: true };
      },
      listDevices: () => ({ devices: store.read.devices().map(viewOf) }),
      revokeDevice: ({ params }) => {
        revoke(params.id);
        return { ok: true };
      },
    },
  };
};
