import type { Id, LentWorkList, LentWorkPage } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** What this computer does for others. Only to read: nothing of it can be changed here. */
export class LentWorkService extends HttpClient {
  list(): Promise<LentWorkList> {
    return this.call('listLentWork');
  }

  /** `after`: the `revision` of the last answer, to get only what is new since. */
  page(machineId: Id, jobId: Id, after: number): Promise<LentWorkPage> {
    return this.call('getLentWork', { params: { id: machineId, jobId }, query: { after } });
  }
}
