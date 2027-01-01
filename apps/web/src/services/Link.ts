import type { Finding, Id, Lending, LinkPairing, LinkState } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** The other computers that run MINION and share work with this one. All but `state` is for the PC only. */
export class LinkService extends HttpClient {
  state(): Promise<LinkState> {
    return this.call('linkState');
  }

  turnOn(): Promise<LinkState> {
    return this.call('turnOnLink');
  }

  turnOff(): Promise<LinkState> {
    return this.call('turnOffLink');
  }

  /** Ends every link. */
  renewKey(): Promise<LinkState> {
    return this.call('renewLinkIdentity');
  }

  /** The one that goes on, or how the latest one ended. */
  async pairing(): Promise<LinkPairing | null> {
    return (await this.call('linkPairing')).pairing;
  }

  showCode(): Promise<LinkPairing> {
    return this.call('createLinkPairing');
  }

  join(address: string, code: string): Promise<LinkPairing> {
    return this.call('joinLink', { body: { address, code } });
  }

  /** `number` only where the code was typed. */
  confirm(number?: string): Promise<LinkPairing> {
    return this.call('confirmLinkPairing', { body: number === undefined ? {} : { number } });
  }

  /** Both computers then say why it ended. */
  async reject(): Promise<void> {
    await this.call('rejectLinkPairing');
  }

  /** Ends it, and this computer forgets it. */
  async cancel(): Promise<void> {
    await this.call('cancelLinkPairing');
  }

  /** Starts to look in the home network. What answers comes from `found`. */
  find(): Promise<Finding> {
    return this.call('findMachines');
  }

  found(): Promise<Finding> {
    return this.call('foundMachines');
  }

  async unlink(id: Id): Promise<void> {
    await this.call('unlinkMachine', { params: { id } });
  }

  /** Replaces all of it. `severalMains`: the owner knows what it means to work for more than one. */
  async lend(id: Id, lending: Lending, severalMains: boolean): Promise<void> {
    await this.call('setLending', { params: { id }, body: { lending, ...(severalMains && { severalMains }) } });
  }
}
