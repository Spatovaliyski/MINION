import { OrcError, type SignIn } from '@orc/contracts';

const signingIn = () => new OrcError('busy', 'Someone is signing in to this account right now');

/**
 * Who may use the login of one account right now. Checks run one after another, and a turn waits
 * for the checks that were asked for before it.
 */
export class Checks {
  #last: Promise<unknown> = Promise.resolve();
  #turns = 0;
  #isSigningIn = false;
  #round = 0;

  /** For what the shared app-server can answer while turns run in it. */
  async run<T>(check: () => Promise<T>): Promise<T> {
    // The owner may take a quarter of an hour, which is too long to wait without a word.
    if (this.#isSigningIn) throw signingIn();
    return this.#next(check);
  }

  /** For what changes the login or replaces the process, which a running turn would not survive. */
  async runAlone<T>(check: () => Promise<T>): Promise<T> {
    this.#refuseDuringTurn();
    return this.run(check);
  }

  /** Holds the account until the owner is done. */
  async signIn(start: () => Promise<SignIn>): Promise<SignIn> {
    this.#refuseDuringTurn();
    if (this.#isSigningIn) throw signingIn();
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

  /** Those that haven't begun fail. Otherwise they would start Codex again right after a dispose. */
  dropWaiting(): void {
    this.#round += 1;
  }

  #refuseDuringTurn(): void {
    if (this.#turns > 0) throw new OrcError('busy', 'This account is in use. Try again when its turn has ended');
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const round = this.#round;
    const next = this.#last.then(() => {
      if (round !== this.#round) throw new OrcError('unavailable', 'The check was stopped');
      return work();
    });
    this.#last = next.catch(() => {});
    return next;
  }
}
