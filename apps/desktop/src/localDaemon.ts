import type { Daemon } from './daemonClient.ts';

export interface LocalDaemon {
  /** The running one, or the one being started. Never two, as they would fight over the data folder. */
  get(): Promise<Daemon>;
  /** None when there is no daemon here, as while the window shows another computer. */
  workingAgents(): Promise<number>;
  stop(): Promise<void>;
  /** Running, starting or still stopping. The app must not end before this is false. */
  isActive(): boolean;
}

export const localDaemon = (start: (onCrash: (details: string) => void) => Promise<Daemon>, onCrash: (details: string) => void): LocalDaemon => {
  let current: Promise<Daemon> | null = null;
  let stopping: Promise<void> | null = null;

  return {
    get: async () => {
      // The one that ends still holds the data folder.
      if (stopping) await stopping;
      if (!current) {
        const started: Promise<Daemon> = start(details => {
          if (current === started) current = null;
          onCrash(details);
        });
        current = started;
        started.catch(() => {
          if (current === started) current = null;
        });
      }
      return current;
    },
    workingAgents: async () => (current ? (await current).workingAgents() : 0),
    stop: () => {
      const running = current;
      if (!running) return stopping ?? Promise.resolve();
      current = null;
      stopping = running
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
