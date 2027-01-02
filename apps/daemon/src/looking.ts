import { OrcError, type FromDaemon, type LookedPage, type ToDaemon } from '@orc/contracts';

/** The desktop app ends its own look earlier. An agent's tool gives up after 45 seconds. */
const TIMEOUT_MS = 30_000;

/** Looks at pages that run on this PC. Only the desktop app can: it has the browser. */
export interface Looking {
  /** `ownPorts`: of MINION itself, which the page must not reach. Throws an OrcError that the agent may read. */
  look(address: string, options: { isNarrow: boolean; ownPorts: readonly number[] }): Promise<LookedPage>;
}

interface Line {
  send(message: Extract<FromDaemon, { type: 'look' }>): void;
  onMessage(listener: (message: ToDaemon) => void): void;
}

export const lookThrough = ({ send, onMessage }: Line, timeoutMs = TIMEOUT_MS): Looking => {
  const waiting = new Map<number, (page: LookedPage | { problem: string }) => void>();
  let last = 0;
  onMessage(message => {
    if (message.type === 'looked') waiting.get(message.id)?.(message.page);
  });

  return {
    look: async (address, { isNarrow, ownPorts }) => {
      const id = ++last;
      const page = await new Promise<LookedPage | { problem: string }>(answer => {
        const late = setTimeout(() => answer({ problem: 'The page took too long' }), timeoutMs);
        waiting.set(id, answered => {
          clearTimeout(late);
          answer(answered);
        });
        send({ type: 'look', id, address, isNarrow, ownPorts: [...ownPorts] });
      }).finally(() => waiting.delete(id));
      if ('problem' in page) throw new OrcError('unavailable', page.problem);
      return page;
    },
  };
};
