import type { StorageView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** A cleanup deletes many small files, which takes minutes on a full disk. */
const CLEAN_TIMEOUT_MS = 10 * 60_000;

/** What the app keeps on the disk. */
export class StorageService extends HttpClient {
  view(): Promise<StorageView> {
    return this.call('storage');
  }

  clean(): Promise<StorageView> {
    return this.call('cleanStorage', undefined, { timeoutMs: CLEAN_TIMEOUT_MS });
  }
}
