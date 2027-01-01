import { clockTime } from '@orc/core';
import { quotaLevel, readingApplies, type Id, type Ms, type QuotaReading, type Reader } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need, startsHere } from '../emit.ts';
import { describeError } from '../log.ts';
import { post } from '../tasks/post.ts';
import { isOver } from '../tasks/steps.ts';

const HALF_HOUR = 30 * 60_000;
const DAY = 24 * 60 * 60_000;

/**
 * The same for every reading of one window. Providers name the reset a few seconds earlier or later
 * each time. A window that never says when it ends is told about once a day.
 */
const windowKey = ({ label, resetsAt, observedAt }: QuotaReading): string =>
  `${label}:${resetsAt === null ? `day-${Math.floor(observedAt / DAY)}` : Math.round(resetsAt / HALF_HOUR)}`;

const isFilling = (reading: QuotaReading, now: Ms): boolean =>
  readingApplies(reading, now) && ['warn', 'wind_down', 'stop'].includes(quotaLevel(reading.usedPct));

/** Projects with work left whose team uses this account. The others have nothing to plan around. */
const concerned = (read: Reader, accountId: Id): Id[] =>
  read
    .projects()
    .filter(({ id }) => startsHere(read, id) && read.roles(id).some(role => role.bindings.some(binding => binding.accountId === accountId)) && read.tasks({ projectId: id }).some(task => !isOver(task)))
    .map(({ id }) => id);

/** Tells Managers once per window that an account is filling up. They read it with their next turn: the app moves the work itself. */
export const watchQuota = ({ store, clock, newId, log }: Core): (() => void) => {
  const tell = (accountIds: ReadonlySet<Id>): void => {
    const now = clock();
    for (const accountId of accountIds) {
      const account = store.read.account(accountId);
      const filling = account && account.removedAt === null ? store.read.quotaReadings(accountId).filter(reading => isFilling(reading, now)) : [];
      if (filling.length === 0) continue;
      const alias = need(account, 'account').alias;
      store.tx(w => {
        for (const projectId of concerned(w, accountId)) {
          for (const reading of filling) {
            const resets = reading.resetsAt === null ? '' : ` It resets ${clockTime(reading.resetsAt, now)}.`;
            const only = reading.model === null ? '' : ` for ${reading.model}`;
            const body = `The account ${alias} has used ${Math.floor(reading.usedPct ?? 0)} % of its ${reading.label} limit${only}.${resets} At the limit, the app moves the work to another account of the role by itself. A role without another one waits for the reset.`;
            const key = `quota:${projectId}:${accountId}:${windowKey(reading)}`;
            post(w, newId, { key, projectId, taskId: null, sender: 'system', recipient: 'lead', body, wakes: false }, now);
          }
        }
      });
    }
  };
  let on = true;
  const unsubscribe = store.subscribe(events => {
    const accountIds = new Set(events.flatMap(event => (event.type === 'quota.updated' ? [event.payload.accountId] : [])));
    if (accountIds.size === 0) return;
    // Not at once: this runs inside the call that stored the reading.
    setImmediate(() => {
      if (!on) return;
      try {
        tell(accountIds);
      } catch (error) {
        log('error', 'The Managers could not be told about a limit', describeError(error));
      }
    });
  });
  return () => {
    on = false;
    unsubscribe();
  };
};
