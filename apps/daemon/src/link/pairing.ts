import { randomBytes } from 'node:crypto';
import {
  linkMessage,
  OrcError,
  TYPED_CODE_TTL_MS,
  type LinkMessage,
  type LinkPairing,
  type MachineSystem,
  type Ms,
  type PairingProblem,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { openChannel, type Channel } from './channel.ts';
import { cancelling, converse, PairingEnded, type Conversation } from './conversation.ts';
import type { Door } from './door.ts';
import type { Identity } from './identity.ts';
import { bindingOf, codeProofOf, commitmentOf, isSame, newLinkCode, numberOf, proofOf, transcriptOf, type Exchange } from './proofs.ts';

const FAILURES_ALLOWED = 10;
const FAILURES_ALLOWED_IN_ALL = 1000;
const FAILURE_WINDOW_MS = 60_000;
const DIAL_MS = 10_000;
/** For what the other computer does by itself. */
const ANSWER_MS = 10_000;

type Step<S extends LinkPairing['side']> = Extract<LinkPairing, { side: S }>['step'];
type Commit = LinkMessage<'pair.commit'>;
/** What the owner says. Resolved once. */
interface Answer {
  given: Promise<void>;
  give(): void;
}

interface Going {
  side: LinkPairing['side'];
  step: LinkPairing['step'];
  /** When the owner has to be done. */
  expiresAt: Ms;
  timer: NodeJS.Timeout | null;
  /** Null once it is used up. In memory only, and never in an event or the log. */
  code: string | null;
  channel: Channel | null;
  number: string | null;
  owner: Answer;
}

export interface PairingParts {
  core: Pick<Core, 'clock' | 'log'>;
  identity(): Identity;
  about: { name: string; version: string; system: MachineSystem };
  dial: Door['dial'];
  /** Where this computer can be reached, to read beside the code. */
  addresses(): string[];
  /** Something has changed. */
  onChange(): void;
  /** For the computer with this key. */
  hello(pin: string): LinkMessage<'hello'>;
  /** Whether two computers have used this key at once. Then it never counts again. */
  isCopied(pin: string): boolean;
  /** Both owners said yes and the other one has greeted. Stores the link and takes the connection over. */
  complete(channel: Channel, hello: LinkMessage<'hello'>, hasGreeted: boolean): void;
}

export interface Pairing {
  view(): LinkPairing | null;
  create(): LinkPairing;
  join(address: string, code: string): LinkPairing;
  confirm(number: string | undefined): LinkPairing;
  reject(): void;
  cancel(): void;
  /** Whether a code is shown that nobody has used. Only then is somebody without a known key let in at all. */
  isWaiting(): boolean;
  /** Somebody who has a code, or says so. Their first message. */
  onCommit(channel: Channel, commit: Commit): void;
  /** When the link is turned off. */
  stop(): void;
}

const newAnswer = (): Answer => {
  let give!: () => void;
  const given = new Promise<void>(resolve => (give = resolve));
  return { given, give };
};
const newNonce = (): string => randomBytes(32).toString('hex');

/** Introduces two computers to each other. One pairing at a time, and nothing is stored before the owner has said yes on both. */
export const createPairing = ({ core: { clock, log }, identity, about, dial, addresses, onChange, hello, isCopied, complete }: PairingParts): Pairing => {
  let now: Going | null = null;
  let failures: { address: string; at: Ms }[] = [];

  const isOver = ({ step }: Going): boolean => step.state === 'paired' || step.state === 'failed';

  const finish = (going: Going, step: Extract<LinkPairing['step'], { state: 'paired' | 'failed' }>): void => {
    if (isOver(going)) return;
    if (going.timer) clearTimeout(going.timer);
    Object.assign(going, { step, code: null, number: null, timer: null });
    if (now === going) onChange();
  };
  /** Tells the other computer too, as far as it is still there. */
  const fail = (going: Going, problem: PairingProblem, versions?: { here: string; there: string }): void => {
    if (isOver(going)) return;
    log('info', `Pairing with another computer ended: ${problem}`, versions);
    void going.channel?.close(cancelling(problem));
    finish(going, { state: 'failed', problem, ...(versions && { versions }) });
  };
  const move = <S extends LinkPairing['side']>(going: Going, step: Step<S>): void => {
    if (isOver(going)) return;
    going.step = step;
    if (now === going) onChange();
  };
  /** From now on the owner has this long. */
  const giveTime = (going: Going): void => {
    if (going.timer) clearTimeout(going.timer);
    going.expiresAt = clock() + TYPED_CODE_TTL_MS;
    going.timer = setTimeout(() => fail(going, 'expired'), TYPED_CODE_TTL_MS);
  };

  const current = (): Going | null => {
    // The timer stands still while the computer sleeps.
    if (now && !isOver(now) && now.expiresAt <= clock()) fail(now, 'expired');
    return now;
  };
  const begin = (side: LinkPairing['side'], code: string, stepUntil: (expiresAt: Ms) => LinkPairing['step']): Going => {
    const open = current();
    if (open && !isOver(open)) throw new OrcError('busy', 'Another pairing is still going on. End it first');
    const going: Going = { side, step: stepUntil(clock() + TYPED_CODE_TTL_MS), code, expiresAt: 0, timer: null, channel: null, number: null, owner: newAnswer() };
    now = going;
    giveTime(going);
    return going;
  };
  const viewOf = ({ side, step }: Going): LinkPairing => ({ side, step }) as LinkPairing;

  /** Runs one side to its end. Whatever goes wrong leads to `failed`, and nothing is stored. */
  const run = async (going: Going, talk: () => Promise<void>): Promise<void> => {
    try {
      await talk();
    } catch (error) {
      if (!(error instanceof PairingEnded)) log('warn', 'Pairing with another computer failed', describeError(error));
      fail(going, error instanceof PairingEnded ? error.problem : 'failed');
    }
  };
  const ensure = (isTrue: boolean, problem: PairingProblem = 'failed'): void => {
    if (!isTrue) throw new PairingEnded(problem);
  };
  const waitForOwner = async (going: Going, talk: Conversation): Promise<void> => {
    await talk.meanwhile(going.owner.given);
    talk.say(linkMessage('pair.confirm', {}));
  };
  const done = (going: Going, channel: Channel, greeting: LinkMessage<'hello'>): void => {
    if (isOver(going)) return;
    // Noticed while the owners were reading numbers.
    ensure(!isCopied(channel.peer.pin), 'key_copied');
    complete(channel, greeting, going.side === 'types');
    finish(going, { state: 'paired', machineId: channel.peer.pin.slice(0, 32) });
  };

  /** The side that shows the code, from the moment somebody had the right one. */
  const show = (going: Going, channel: Channel, commit: Commit, exchange: Exchange, code: string): Promise<void> =>
    run(going, async () => {
      const talk = converse(channel, ['pair_types', 'main']);
      const nonce = newNonce();
      talk.say(linkMessage('pair.nonce', { nonce, ...about }));
      if (commit.version !== about.version) {
        // It sees that by itself, and says so once it has read which version this is.
        await talk.next('pair.cancel', ANSWER_MS).catch(() => {});
        return fail(going, 'version', { here: about.version, there: commit.version });
      }
      const reveal = await talk.next('pair.reveal', ANSWER_MS);
      ensure(isSame(commitmentOf(reveal.nonce, exchange.pinB), commit.commitment));
      const transcript = transcriptOf(exchange, { ...about, nonce }, { name: commit.name, version: commit.version, nonce: reveal.nonce });
      talk.say(linkMessage('pair.proof', { proof: proofOf(code, 'A', transcript) }));
      const { proof } = await talk.next('pair.proof', ANSWER_MS);
      ensure(isSame(proof, proofOf(code, 'B', transcript)));

      const number = numberOf(transcript);
      giveTime(going);
      const shown = { number, name: commit.name, version: commit.version, expiresAt: going.expiresAt };
      move<'shows'>(going, { state: 'number', ...shown });
      await talk.next('pair.confirm', TYPED_CODE_TTL_MS);
      move<'shows'>(going, { state: 'confirm', ...shown });
      await waitForOwner(going, talk);
      // Stored only now that the other one has both answers as well. It does the same when it gets ours.
      const greeting = await talk.next('hello', ANSWER_MS);
      done(going, channel, greeting);
    });

  /** The side where the code is typed. */
  const type = (going: Going, address: string, code: string): Promise<void> =>
    run(going, async () => {
      let dialled: Awaited<ReturnType<Door['dial']>>;
      try {
        dialled = await dial(address, DIAL_MS);
      } catch (error) {
        log('info', 'The other computer could not be reached', { message: (error as Error).message });
        throw new PairingEnded('unreachable');
      }
      const { socket, peer } = dialled;
      const own = identity();
      if (isOver(going) || peer.pin === own.pin || isCopied(peer.pin)) socket.destroy();
      if (isOver(going)) return;
      ensure(peer.pin !== own.pin, 'same_machine');
      ensure(!isCopied(peer.pin), 'key_copied');
      const channel = openChannel(socket, peer, log);
      going.channel = channel;
      // 'main': what the other one is once both have said yes, when it greets.
      const talk = converse(channel, ['pair_shows', 'main']);
      const exchange = { binding: bindingOf(socket), pinA: peer.pin, pinB: own.pin };
      const nonce = newNonce();
      talk.say(linkMessage('pair.commit', { commitment: commitmentOf(nonce, own.pin), codeProof: codeProofOf(code, exchange), ...about }));
      const other = await talk.next('pair.nonce', ANSWER_MS).catch((error: PairingEnded) => {
        // One that shows no code just hangs up.
        throw error.problem === 'disconnected' ? new PairingEnded('wrong_code') : error;
      });
      if (other.version !== about.version) return fail(going, 'version', { here: about.version, there: other.version });
      talk.say(linkMessage('pair.reveal', { nonce }));
      const transcript = transcriptOf(exchange, other, { ...about, nonce });
      const { proof } = await talk.next('pair.proof', ANSWER_MS);
      ensure(isSame(proof, proofOf(code, 'A', transcript)));
      talk.say(linkMessage('pair.proof', { proof: proofOf(code, 'B', transcript) }));

      going.code = null;
      going.number = numberOf(transcript);
      giveTime(going);
      const shown = { name: other.name, version: other.version, expiresAt: going.expiresAt };
      move<'types'>(going, { state: 'number', ...shown });
      await waitForOwner(going, talk);
      await talk.next('pair.confirm', TYPED_CODE_TTL_MS);
      talk.say(hello(peer.pin));
      const greeting = await talk.next('hello', ANSWER_MS);
      done(going, channel, greeting);
    });

  const isWaiting = (): boolean => {
    const going = current();
    return going?.side === 'shows' && going.step.state === 'waiting' && going.code !== null;
  };

  return {
    view: () => {
      const going = current();
      return going && viewOf(going);
    },
    create: () => {
      const code = newLinkCode();
      const going = begin('shows', code, expiresAt => ({ state: 'waiting', code, addresses: addresses(), expiresAt }));
      onChange();
      return viewOf(going);
    },
    join: (address, code) => {
      const going = begin('types', code, () => ({ state: 'connecting' }));
      onChange();
      void type(going, address, code);
      return viewOf(going);
    },
    confirm: number => {
      const going = current();
      if (!going || isOver(going)) throw new OrcError('conflict', 'This pairing is over. Start again with a new code');
      if (going.side === 'types') {
        if (going.step.state !== 'number') throw new OrcError('conflict', 'There is no number to confirm right now');
        if (number === undefined || going.number === null) throw new OrcError('invalid', 'Enter the number that the other computer shows');
        if (!isSame(number, going.number)) fail(going, 'wrong_number');
        else {
          move<'types'>(going, { ...going.step, state: 'confirm' });
          going.owner.give();
        }
      } else {
        if (going.step.state !== 'confirm') throw new OrcError('conflict', 'Enter the number on the other computer first');
        going.owner.give();
      }
      return viewOf(going);
    },
    reject: () => {
      const going = current();
      if (going) fail(going, 'rejected');
    },
    cancel: () => {
      const going = current();
      if (!going) return;
      fail(going, 'rejected');
      now = null;
      onChange();
    },
    isWaiting,
    onCommit: (channel, commit) => {
      const { ip, pin } = channel.peer;
      const at = clock();
      failures = failures.filter(row => row.at > at - FAILURE_WINDOW_MS);
      const isBlocked = failures.length >= FAILURES_ALLOWED_IN_ALL || failures.filter(row => row.address === ip).length >= FAILURES_ALLOWED;
      const going = isWaiting() ? now : null;
      const code = going?.code;
      const exchange = { binding: bindingOf(channel.socket), pinA: identity().pin, pinB: pin };
      // A blocked one hears the same as with a wrong code, so that it learns nothing by going on.
      if (!going || !code || isBlocked || !isSame(commit.codeProof, codeProofOf(code, exchange))) {
        if (going && !isBlocked) failures.push({ address: ip, at });
        log('warn', 'Somebody tried to pair with a wrong code', { address: ip });
        return void channel.close(cancelling('wrong_code'));
      }
      // Used up, whatever follows. Otherwise somebody could hang up and try until the numbers are equal by chance.
      going.code = null;
      going.channel = channel;
      // Not before the code was right: nobody else learns what is known of a key.
      if (isCopied(pin)) return fail(going, 'key_copied');
      onChange();
      void show(going, channel, commit, exchange, code);
    },
    stop: () => {
      if (now) fail(now, 'rejected');
      now = null;
    },
  };
};
