import type { Finding, HandoverReview, HandoverView, Id, Lending, LinkPairing, LinkState, Sha } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** A whole project is checked and brought in before the answer comes. */
const TAKE_TIMEOUT_MS = 10 * 60_000;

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

  /**
   * `copyMayGo`: also deletes projects of that computer that wait here complete, each maybe the last copy. Without it, such a
   * copy makes this fail with `conflict`, see `isCopyRefusal`.
   */
  async unlink(id: Id, copyMayGo = false): Promise<void> {
    await this.call('unlinkMachine', { params: { id }, ...(copyMayGo && { body: { copyMayGo } }) });
  }

  /** Replaces all of it. `severalMains`: the owner knows what it means to work for more than one. */
  async lend(id: Id, lending: Lending, severalMains: boolean): Promise<void> {
    await this.call('setLending', { params: { id }, body: { lending, ...(severalMains && { severalMains }) } });
  }

  /** What this computer keeps of a project of that main. */
  async deleteCopy(machineId: Id, projectId: Id): Promise<void> {
    await this.call('deleteProjectCopy', { params: { id: machineId, projectId } });
  }

  /** Those that go on, and the latest one of each project. */
  async handovers(): Promise<HandoverView[]> {
    return (await this.call('listHandovers')).handovers;
  }

  /** Asks that computer to become the main one of the project. */
  async propose(projectId: Id, machineId: Id): Promise<void> {
    await this.call('proposeHandover', { params: { id: projectId }, body: { machineId } });
  }

  async accept(handoverId: Id, rootPath: string): Promise<void> {
    await this.call('acceptHandover', { params: { id: handoverId }, body: { rootPath } });
  }

  /** Also refuses one that was proposed here. */
  async cancelHandover(handoverId: Id): Promise<void> {
    await this.call('cancelHandover', { params: { id: handoverId } });
  }

  /** Without the word of the old main computer, which is then unlinked. `name`: that of the project, as the owner typed it. */
  async take(handoverId: Id, name: string): Promise<void> {
    await this.call('takeHandover', { params: { id: handoverId }, body: { name } }, { timeoutMs: TAKE_TIMEOUT_MS });
  }

  review(handoverId: Id): Promise<HandoverReview> {
    return this.call('reviewHandover', { params: { id: handoverId } });
  }

  /** From now on the arrived project may run here. */
  async confirmArrival(handoverId: Id): Promise<void> {
    await this.call('confirmHandover', { params: { id: handoverId } });
  }

  /** Only after the other one was unlinked. `name`: that of the project, as the owner typed it. */
  async recoverMain(projectId: Id, name: string): Promise<void> {
    await this.call('recoverMain', { params: { id: projectId }, body: { name } });
  }

  /** Ends that two computers claim the project. */
  async chooseMain(projectId: Id, main: 'here' | 'there'): Promise<void> {
    await this.call('chooseMain', { params: { id: projectId }, body: { main } });
  }

  /** Runs the commits of a helper that is gone on this computer, without an approval. Fails with `stale` for another commit. */
  async continueHere(taskId: Id, headSha: Sha): Promise<void> {
    await this.call('continueHere', { params: { id: taskId }, body: { headSha } });
  }
}
