import type { TLSSocket } from 'node:tls';
import {
  LINK_FRAME,
  LINK_MAX_FRAME_BYTES,
  LINK_MAX_GREETING_BYTES,
  linkMessage,
  linkMessages,
  OrcError,
  readLinkMessage,
  SOCKET_MAX_BUFFER_BYTES,
  type LinkMessage,
  type LinkRefusal,
  type LinkSide,
  type Log,
} from '@orc/contracts';
import { describeError } from '../log.ts';
import { createFrameReader, frameOf } from './frames.ts';

/** More refused messages than this in a minute, and the connection ends. */
const MAX_REFUSALS = 20;
const REFUSAL_WINDOW_MS = 60_000;
/** One frame, however slow the network. */
const FRAME_MS = 30_000;
/** So much may wait to be sent, and then a sender with more waits too. */
const MAX_WAITING_BYTES = 4 * 1024 ** 2;
/** For the last message to arrive. */
const GOODBYE_MS = 1000;

/** Who is at the other end, as TLS has proven it. */
export interface Peer {
  pin: string;
  /** In base64, DER. */
  publicKey: string;
  /** The number it was reached at or came from. */
  ip: string;
  /** What this computer dialled. Null when the other one did. */
  dialled: string | null;
}

export interface Listener {
  /** What the other one is to this computer now. */
  sides: readonly LinkSide[];
  isSameVersion: boolean;
  /** For strangers: the first thing that is refused ends it. */
  isStrict?: boolean;
  /** `bytes`: of a message that has some, exactly as many as it says. */
  onMessage(message: LinkMessage, bytes: Buffer | null): void;
  /** Not after `close`, which is this side's own doing. */
  onClose(): void;
}

/** One connection to another MINION. It reads nothing before `listen`, and lets through only what the closed list allows. */
export interface Channel {
  readonly peer: Peer;
  readonly socket: TLSSocket;
  isOpen(): boolean;
  listen(listener: Listener): void;
  send(message: LinkMessage, bytes?: Uint8Array): void;
  /** Resolves when there is room for more, and at once when the connection is over. */
  drained(): Promise<void>;
  /** Says no to a message. The connection goes on, unless that happens too often. */
  refuse(code: LinkRefusal | 'busy'): void;
  pause(): void;
  resume(): void;
  /** From now on nothing of the other side counts. Resolves when the connection is gone. */
  close(last?: LinkMessage): Promise<void>;
}

const jsonFrame = (message: LinkMessage): Buffer => {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > LINK_MAX_FRAME_BYTES) throw new OrcError('invalid', `The message "${message.t}" is too long for another computer`);
  return frameOf(LINK_FRAME.json, body);
};

/** The last words on a connection that is never read, such as to a computer that was unlinked while it was away. */
export const sayGoodbye = (socket: TLSSocket, last?: LinkMessage): Promise<void> =>
  new Promise(resolve => {
    if (socket.destroyed) return resolve();
    const timer = setTimeout(() => socket.destroy(), GOODBYE_MS);
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    // Thrown away unread. Unread bytes would make the system drop the last message as well.
    socket.resume();
    // Not `destroy`: what was said just before, such as that a job has ended, would get lost.
    if (last) socket.end(jsonFrame(last));
    else socket.end();
  });

export const openChannel = (socket: TLSSocket, peer: Peer, log: Log): Channel => {
  let listener: Listener | null = null;
  let isOpen = true;
  let isPaused = false;
  let isReading = false;
  let awaited: LinkMessage | null = null;
  let refusals: number[] = [];
  let slow: ReturnType<typeof setTimeout> | null = null;

  const reader = createFrameReader((kind, length) => {
    if (awaited) return kind === LINK_FRAME.binary && length === (awaited as { bytes?: number }).bytes;
    return kind === LINK_FRAME.json && length > 0 && length <= (listener?.isSameVersion ? LINK_MAX_FRAME_BYTES : LINK_MAX_GREETING_BYTES);
  });

  const stopWaiting = (): void => {
    if (slow) clearTimeout(slow);
    slow = null;
  };
  const end = (): Listener | null => {
    if (!isOpen) return null;
    isOpen = false;
    stopWaiting();
    const last = listener;
    listener = null;
    return last;
  };
  /** Not wanted by this side's owner, so they are told. */
  const cut = (why?: string): void => {
    const last = end();
    socket.destroy();
    if (!last) return;
    if (why) log('warn', `Ended the connection to ${peer.ip}: ${why}`);
    last.onClose();
  };

  const write = (bytes: Buffer): void => {
    // Somebody who makes this side answer, but never reads the answers, would fill its memory.
    if (!socket.write(bytes) && socket.writableLength > SOCKET_MAX_BUFFER_BYTES) socket.pause();
  };
  socket.on('drain', () => !isPaused && isOpen && socket.resume());

  const send: Channel['send'] = (message, bytes) => {
    if (!isOpen) return;
    write(jsonFrame(message));
    if (bytes) write(frameOf(LINK_FRAME.binary, bytes));
  };
  const refuse: Channel['refuse'] = code => {
    if (!isOpen) return;
    const error = linkMessage('error', { code });
    const now = performance.now();
    refusals = [...refusals.filter(at => at > now - REFUSAL_WINDOW_MS), now];
    if (listener?.isStrict !== true && refusals.length < MAX_REFUSALS) return send(error);
    const last = end();
    void sayGoodbye(socket, error);
    log('warn', `Ended the connection to ${peer.ip}: it sent what it may not (${code})`);
    last?.onClose();
  };

  const deliver = (message: LinkMessage, bytes: Buffer | null): void => {
    try {
      listener?.onMessage(message, bytes);
    } catch (error) {
      log('error', `The message "${message.t}" of another computer could not be handled`, describeError(error));
      refuse('invalid');
    }
  };
  /** A listener can pause, close, or hand over to another one while this runs, so it looks again each time. */
  const read = (): void => {
    if (isReading) return;
    isReading = true;
    try {
      while (isOpen && !isPaused && listener) {
        const frame = reader.next();
        if (!frame) break;
        stopWaiting();
        if (awaited) {
          const message = awaited;
          awaited = null;
          deliver(message, frame.body);
          continue;
        }
        const result = readLinkMessage(frame.body, listener);
        if (!result.ok) {
          refuse(result.code);
          continue;
        }
        if ((linkMessages[result.message.t] as { isBinary?: true }).isBinary) awaited = result.message;
        else deliver(result.message, null);
      }
    } catch (error) {
      cut((error as Error).message);
    } finally {
      isReading = false;
    }
    if (!isOpen || isPaused || !(reader.isPartial() || awaited)) stopWaiting();
    else slow ??= setTimeout(() => cut('it was too slow'), FRAME_MS);
  };

  socket.on('error', () => cut());
  socket.on('close', () => cut());
  socket.on('end', () => cut());

  return {
    peer,
    socket,
    isOpen: () => isOpen,
    listen: next => {
      if (!isOpen) return next.onClose();
      const isFirst = listener === null;
      listener = next;
      if (isFirst) {
        socket.on('data', (chunk: Buffer) => {
          if (!isOpen) return;
          reader.push(chunk);
          read();
        });
      }
    },
    send,
    drained: () =>
      new Promise(resolve => {
        if (!isOpen || socket.destroyed || socket.writableLength <= MAX_WAITING_BYTES) return resolve();
        const done = (): void => {
          socket.off('drain', done);
          socket.off('close', done);
          resolve();
        };
        socket.on('drain', done);
        socket.on('close', done);
      }),
    refuse,
    pause: () => {
      isPaused = true;
      socket.pause();
    },
    resume: () => {
      isPaused = false;
      if (!isOpen) return;
      socket.resume();
      read();
    },
    close: last => {
      end();
      return sayGoodbye(socket, last);
    },
  };
};
