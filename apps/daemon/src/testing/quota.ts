import type { Id, Store } from '@orc/contracts';

/** A new reading, as if the provider had just sent it. */
export const emitQuota = (store: Store, accountId: Id, usedPct: number, resetsAt = Date.now() + 3 * 3_600_000): void => {
  store.tx(w => {
    const at = Date.now();
    w.saveQuota(accountId, [{ label: '5h', minutes: 300, usedPct, resetsAt, model: null, observedAt: at, source: 'test' }]);
    w.emit({ type: 'quota.updated', payload: { accountId, readings: w.quotaReadings(accountId), limitedUntil: null }, projectId: null, at });
  });
};
