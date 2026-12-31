import type { Clock, Id, Log, Platform, Store } from '@orc/contracts';

/** What every service gets. Services know each other only through what app.ts passes them. */
export interface Core {
  store: Store;
  platform: Platform;
  clock: Clock;
  newId(): Id;
  log: Log;
  /** This instance's own folder, for a demo the demo's. */
  dataDir: string;
}
