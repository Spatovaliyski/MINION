import type { WorkingNow } from '@orc/contracts';
import type { Daemon } from './daemonClient.ts';

export interface LocalDaemon {
  /** The running one, or the one being started. Never two, as they would fight over the data folder. */
  get(): Promise<Daemon>;
  /** Nobody when there is no daemon here, as while the window shows another computer, and while it starts. */
  working(): Promise<WorkingNow>;
  stop(): Promise<void>;
  /** Running, starting or still stopping. The app must not end before this is false. */
  isActive(): boolean;
}

export const localDaemon = (start: (onCrash: (details: string) => void) => Promise<Daemon>, onCrash: (details: string) => void): LocalDaemon => {
  let current: Promise<Daemon> | null = null;
  /** The one of `current`, once it runs. */
  let running: Daemon | null = null;
  let stopping: Promise<void> | null = null;

  return {
    get: async () => {
      // The one that ends still holds the data folder.
      if (stopping) await stopping;
      if (!current) {
        const started: Promise<Daemon> = start(details => {
          if (current === started) current = running = null;
          onCrash(details);
        });
        current = started;
        started.then(
          daemon => {
            if (current === started) running = daemon;
          },
          () => {
            if (current === started) current = null;
          },
        );
      }
      return current;
    },
    working: async () => running?.working() ?? { own: 0, others: [] },
    stop: () => {
      const started = current;
      if (!started) return stopping ?? Promise.resolve();
      current = running = null;
      stopping = started
        .then(
          daemon => daemon.stop(),
          () => {},
        )
        .finally(() => (stopping = null));
      return stopping;
    },
    isActive: () => current !== null || stopping !== null,
  };
};
