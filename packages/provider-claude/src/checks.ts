import { OrcError, type SignIn } from '@orc/contracts';

/**
 * Who may use the login of one account right now. Every check, sign-in and turn starts a Claude
 * Code of its own, and two that renew the same login at once can sign it out. So checks run one
 * after another, a turn waits for them, and nothing is checked while a turn runs.
 */
export class Checks {
  #last: Promise<unknown> = Promise.resolve();
  #turns = 0;
  #isSigningIn = false;
  #round = 0;

  async run<T>(check: () => Promise<T>): Promise<T> {
    this.#refuseWhileInUse();
    return this.#next(check);
  }

  /** Holds the account until the owner is done. */
  async signIn(start: () => Promise<SignIn>): Promise<SignIn> {
    this.#refuseWhileInUse();
    this.#isSigningIn = true;
    const ended = () => void (this.#isSigningIn = false);
    const { promise, resolve, reject } = Promise.withResolvers<SignIn>();
    void this.#next(async () => {
      const { url, finished, cancel } = await start();
      const result = finished.finally(ended);
      // A cancelled one needs a moment to end. What is asked for meanwhile waits for that.
      resolve({ url, finished: result, cancel: () => (ended(), cancel()) });
      await result;
    }).catch((error: unknown) => (ended(), reject(error)));
    return promise;
  }

  /** Counts as running from now on, although it has to wait for `ready`. */
  startTurn(): { ready: Promise<void>; end(): void } {
    this.#turns += 1;
    let isRunning = true;
    const end = () => {
      if (isRunning) this.#turns -= 1;
      isRunning = false;
    };
    return { ready: this.#last.then(() => {}), end };
  }

  /** Those that haven't begun fail. Otherwise they would start Claude Code right after a dispose. */
  dropWaiting(): void {
    this.#round += 1;
  }

  #refuseWhileInUse(): void {
    if (this.#turns > 0) throw new OrcError('busy', 'This account is in use. Try again when its turn has ended.');
    // The owner may take ten minutes, which is too long to wait without a word.
    if (this.#isSigningIn) throw new OrcError('busy', 'Someone is signing in to this account right now.');
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const round = this.#round;
    const next = this.#last.then(() => {
      if (round !== this.#round) throw new OrcError('unavailable', 'The check was stopped.');
      return work();
    });
    this.#last = next.catch(() => {});
    return next;
  }
}
