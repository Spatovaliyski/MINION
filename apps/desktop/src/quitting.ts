import type { WorkingNow } from '@orc/contracts';

/** A daemon that is this slow is not well. The owner then decides without knowing. */
const ANSWER_MS = 3_000;
/** Another program can call off a shutdown. After this long, quitting is the owner's own wish again. */
const SYSTEM_ENDS_MS = 2 * 60_000;

export const isAnyoneWorking = ({ own, others }: WorkingNow): boolean => own > 0 || others.length > 0;

export interface QuittingParts {
  working(): Promise<WorkingNow>;
  /** Null: nobody can tell. `signal`: takes the question off the screen, and then the answer doesn't count. */
  ask(now: WorkingNow | null, signal: AbortSignal): Promise<boolean>;
  /** False when the owner keeps the app open for something that isn't saved. */
  mayLeave(): Promise<boolean>;
  /** From here on nothing is asked any more. */
  quit(): void;
}

export interface Quitting {
  /** The owner wants to quit, by whichever way. A second wish while the first is being asked about adds nothing. */
  want(): Promise<void>;
  /** The system shuts down, restarts or signs out. It must never wait for an answer about agents. */
  systemEnds(): void;
}

/** Asks before quitting ends work, of this computer or for a linked one. */
export const createQuitting = ({ working, ask, mayLeave, quit }: QuittingParts): Quitting => {
  let systemEndsAt = -Infinity;
  let asking: AbortController | null = null;
  const doesSystemEnd = () => Date.now() - systemEndsAt < SYSTEM_ENDS_MS;

  const whoWorks = async (signal: AbortSignal): Promise<WorkingNow | null> => {
    const { promise, resolve } = Promise.withResolvers<null>();
    const timer = setTimeout(resolve, ANSWER_MS, null);
    signal.addEventListener('abort', () => resolve(null), { once: true });
    try {
      return await Promise.race([working().catch(() => null), promise]);
    } finally {
      clearTimeout(timer);
    }
  };
  const mayStopWork = async (signal: AbortSignal): Promise<boolean> => {
    if (doesSystemEnd()) return true;
    const now = await whoWorks(signal);
    if (doesSystemEnd() || (now && !isAnyoneWorking(now))) return true;
    return (await ask(now, signal)) || doesSystemEnd();
  };

  return {
    want: async () => {
      if (asking) return;
      asking = new AbortController();
      try {
        if ((await mayStopWork(asking.signal)) && (await mayLeave())) quit();
      } finally {
        asking = null;
      }
    },
    systemEnds: () => {
      systemEndsAt = Date.now();
      asking?.abort();
    },
  };
};
