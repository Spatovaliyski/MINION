import { OrcError, type FromDaemon, type ToDaemon, type VideoLook, type VideoSeen } from '@orc/contracts';

/** The desktop app ends its own look earlier. With the wait for its turn, a tool has to answer within 45 seconds. */
const TIMEOUT_MS = 34_000;

/** Looks into the file of a video, with what can read one. */
export interface Watching {
  /** Throws an OrcError when it can't. */
  watch(wanted: VideoLook): Promise<VideoSeen>;
}

interface Line {
  send(message: Extract<FromDaemon, { type: 'watch' }>): void;
  onMessage(listener: (message: ToDaemon) => void): void;
}

/** Through the desktop app: its browser can read videos, and does so in a window that nobody sees. */
export const watchThrough = ({ send, onMessage }: Line, timeoutMs = TIMEOUT_MS): Watching => {
  const waiting = new Map<number, (seen: VideoSeen | { problem: string }) => void>();
  let last = 0;
  onMessage(message => {
    if (message.type === 'watched') waiting.get(message.id)?.(message.seen);
  });

  return {
    watch: async wanted => {
      const id = ++last;
      const seen = await new Promise<VideoSeen | { problem: string }>(answer => {
        const late = setTimeout(() => answer({ problem: 'Reading the video took too long' }), timeoutMs);
        waiting.set(id, answered => {
          clearTimeout(late);
          answer(answered);
        });
        send({ type: 'watch', id, wanted });
      }).finally(() => waiting.delete(id));
      if ('problem' in seen) throw new OrcError('unavailable', seen.problem);
      return seen;
    },
  };
};
