import type { HomeNetwork, HomePairing } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** The address of this PC in the home network. */
export class HomeNetworkService extends HttpClient {
  state(): Promise<HomeNetwork> {
    return this.call('homeNetwork');
  }

  turnOn(): Promise<HomeNetwork> {
    return this.call('turnOnHomeNetwork');
  }

  turnOff(): Promise<HomeNetwork> {
    return this.call('turnOffHomeNetwork');
  }

  /** Every other PC has to trust the new one. */
  renewCertificate(): Promise<HomeNetwork> {
    return this.call('renewHomeCertificate');
  }

  createPairing(): Promise<HomePairing> {
    return this.call('createHomePairing');
  }

  async cancelPairing(): Promise<void> {
    await this.call('cancelHomePairing');
  }
}
