import { linkMessage, type LinkMessage, type LinkMessageName, type LinkSide, type Ms, type PairingProblem } from '@orc/contracts';
import type { Channel } from './channel.ts';

/** Why a pairing ended. Never anything of the code or the numbers in it. */
export class PairingEnded extends Error {
  readonly problem: PairingProblem;
  constructor(problem: PairingProblem) {
    super(`The pairing ended: ${problem}`);
    this.problem = problem;
  }
}

export interface Conversation {
  /** The next message, which has to be this one. Anything else ends the pairing. */
  next<N extends LinkMessageName>(name: N, timeoutMs: Ms): Promise<LinkMessage<N>>;
  say(message: LinkMessage): void;
  /** Rejects as soon as the other one leaves or cancels, also while nobody waits for a message. */
  ended: Promise<never>;
  /** Waits for something else, such as the owner, as long as the other one is there. */
  meanwhile<T>(other: Promise<T>): Promise<T>;
}

/** One pairing in its order. Nobody can skip a step, repeat one or say something else in between. */
export const converse = (channel: Channel, sides: readonly LinkSide[]): Conversation => {
  const waiting: LinkMessage[] = [];
  let wanted: { name: LinkMessageName; resolve(message: LinkMessage): void } | null = null;
  let fail!: (error: PairingEnded) => void;
  const ended = new Promise<never>((_, reject) => (fail = reject));
  ended.catch(() => {});

  const hand = (): void => {
    const message = waiting[0];
    if (!message || !wanted) return;
    if (message.t !== wanted.name) return fail(new PairingEnded('failed'));
    waiting.shift();
    const { resolve } = wanted;
    wanted = null;
    resolve(message);
  };

  channel.listen({
    sides,
    isSameVersion: false,
    isStrict: true,
    onMessage: message => {
      if (message.t === 'pair.cancel') return fail(new PairingEnded(message.problem));
      if (message.t === 'error') return fail(new PairingEnded(message.code === 'version' ? 'version' : 'failed'));
      // To one that it doesn't know any more.
      if (message.t === 'unlink') return fail(new PairingEnded('disconnected'));
      // One that still believes that it is linked greets first. That counts only once it is asked for.
      if (message.t === 'hello' && wanted?.name !== 'hello') return;
      waiting.push(message);
      // Each side waits for the other one after everything it says, so there is never more than one.
      if (waiting.length > 1) return fail(new PairingEnded('failed'));
      hand();
    },
    onClose: () => fail(new PairingEnded('disconnected')),
  });

  const meanwhile = <T>(other: Promise<T>): Promise<T> => Promise.race([ended, other]);
  return {
    ended,
    meanwhile,
    say: message => channel.send(message),
    next: async (name, timeoutMs) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new PairingEnded('disconnected')), timeoutMs)));
      const message = new Promise<LinkMessage>(resolve => {
        wanted = { name, resolve };
        hand();
      });
      try {
        return (await meanwhile(Promise.race([message, late]))) as LinkMessage<typeof name>;
      } finally {
        clearTimeout(timer);
      }
    },
  };
};

export const cancelling = (problem: PairingProblem): LinkMessage => linkMessage('pair.cancel', { problem });
