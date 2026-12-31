import { {{apiBase}} } from '{{apiBaseModule}}';
import config from '{{configModule}}';
import { to__Entity__ } from './__entity__';

/**
 * Thin client for the __entities__ endpoints. Builds requests, goes through the
 * base client (it owns auth), maps wire → domain, and lets errors propagate to
 * the hook that decides what the user sees.
 */
export class __Entities__Service extends {{apiBase}} {
  constructor(...args: ConstructorParameters<typeof {{apiBase}}>) {
    super(...args);
    // endpoint from config, never hard-coded: config.{{serviceUrlKey}}
  }

  async list(scopeId: string, filterId?: string): Promise<__Entities__Service.__Entity__[]> {
    const response = await {{apiCall}};
    return response.map(to__Entity__);
  }

  /**
   * <Say what the name hides, e.g. "replaces the whole set, not a delta".>
   */
  async update(scopeId: string, __entity__: __Entities__Service.__Entity__): Promise<void> {
    await {{apiCall}};
  }
}

export namespace __Entities__Service {
  // The app's own shape. Wire types never leave this folder.
  export type __Entity__ = {
    id: string;
    name: string;
    status: __Entity__Status;
    createdAtEpochSeconds: number;
  };

  export type __Entity__Status = 'unknown' | 'active' | 'archived';
}
