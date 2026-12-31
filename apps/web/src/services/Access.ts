import type { DeviceView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** This device's pairing with the PC. */
export class AccessService extends HttpClient {
  /** Uses up a one-time code. The answer sets the device cookie, which page code never sees. */
  async exchange(code: string, name: string): Promise<DeviceView> {
    return (await this.call('exchangeCode', { body: { code, name } })).device;
  }

  /** Revokes this device. It has to be paired again afterwards. */
  async signOut(): Promise<void> {
    await this.call('signOut');
  }
}
