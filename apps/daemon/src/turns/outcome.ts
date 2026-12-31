import { limitBackoff } from '@orc/core';
import type { DoneEvent, Id, Ms, Writer } from '@orc/contracts';
import { emitQuota, need } from '../emit.ts';

/**
 * A limit for one model fills up that model's window and leaves the account's other models alone.
 * Without a reset time the reading counts until it is stale, and then the next turn finds out.
 */
const fillWindow = (w: Writer, accountId: Id, model: string, resetsAt: Ms | null, at: Ms): void => {
  const known = w.quotaReadings(accountId).find(reading => reading.model === model);
  w.saveQuota(accountId, [
    {
      // The provider's own name for the window, so that its next report replaces this one.
      label: known?.label ?? `limit-${model}`,
      minutes: known?.minutes ?? null,
      usedPct: 100,
      resetsAt: resetsAt !== null && resetsAt > at ? resetsAt : null,
      model,
      observedAt: at,
      source: 'limit',
    },
  ]);
};

/** What the end of a turn says about its account. The caller sends `account.updated` afterwards. */
export const applyToAccount = (w: Writer, accountId: Id, done: DoneEvent, reason: string | null, at: Ms): void => {
  const account = need(w.account(accountId), 'account');
  if (done.outcome === 'ok') {
    if (account.limitedUntil === null && account.limitStrikes === 0) return;
    w.updateAccount(accountId, { limitedUntil: null, limitStrikes: 0 });
    emitQuota(w, accountId, at);
  } else if (done.outcome === 'limit') {
    if (done.model !== null) fillWindow(w, accountId, done.model, done.resetsAt, at);
    else w.updateAccount(accountId, limitBackoff({ resetsAt: done.resetsAt, strikes: account.limitStrikes, now: at }));
    emitQuota(w, accountId, at);
  } else if (done.outcome === 'error' && done.kind === 'auth') {
    w.updateAccount(accountId, { status: 'expired', checkedAt: at });
  } else if (done.outcome === 'error' && done.kind === 'sandbox') {
    w.updateAccount(accountId, { sandbox: 'needs_setup', sandboxNote: reason });
  }
};

/** A provider that lost its count starts again from zero, and then the total is this turn's cost. */
export const turnCost = (before: number, total: number): number =>
  Math.round((total >= before ? total - before : total) * 1e6) / 1e6;
