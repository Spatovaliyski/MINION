import type { DeviceView, Id, Pairing, PhoneAccess } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** Turning on waits for Tailscale and for a request to come back from outside. */
const TURN_ON_TIMEOUT_MS = 60_000;

/** Phone access and the paired devices. */
export class PhoneService extends HttpClient {
  access(): Promise<PhoneAccess> {
    return this.call('phoneAccess');
  }

  /** Also checks again, after each thing that was fixed. */
  turnOn(): Promise<PhoneAccess> {
    return this.call('turnOnPhoneAccess', undefined, { timeoutMs: TURN_ON_TIMEOUT_MS });
  }

  turnOff(): Promise<PhoneAccess> {
    return this.call('turnOffPhoneAccess');
  }

  /** Revoked devices are dropped: they can't come back. */
  async devices(): Promise<DeviceView[]> {
    return (await this.call('listDevices')).devices.filter(device => device.revokedAt === null);
  }

  async remove(id: Id): Promise<void> {
    await this.call('revokeDevice', { params: { id } });
  }

  /** A new code replaces an unused earlier one. */
  createPairing(host: string): Promise<Pairing> {
    return this.call('createPairing', { body: { host } });
  }

  async cancelPairing(): Promise<void> {
    await this.call('cancelPairing');
  }
}
