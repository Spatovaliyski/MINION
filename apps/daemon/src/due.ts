import type { EventType, Ms } from '@orc/contracts';
import type { Core } from './core.ts';
import { describeError } from './log.ts';

/** After a failure, such as a database that was locked. */
const RETRY_MS = 5000;

/**
 * Looks at once, after each event that can bring something with a time limit or end one early, and when the next limit is over.
 * `look` does what is due and returns how long until then, `Infinity` for nothing. Returns what ends it.
 */
export const watchDue = ({ store, log }: Pick<Core, 'store' | 'log'>, { relevant, look, failure }: { relevant: ReadonlySet<EventType>; look: () => Ms; failure: string }): (() => void) => {
  let on = true;
  let queued = false;
  let timer: NodeJS.Timeout | undefined;
  const pass = (): void => {
    queued = false;
    if (!on) return;
    clearTimeout(timer);
    let next = RETRY_MS;
    try {
      next = look();
    } catch (error) {
      log('error', failure, describeError(error));
    }
    if (next === Infinity) return;
    timer = setTimeout(pass, Math.max(next, 0) + 1);
    timer.unref();
  };
  // Not at once: this runs inside the call that stored the event.
  const unsubscribe = store.subscribe(events => {
    if (queued || !events.some(({ type }) => relevant.has(type))) return;
    queued = true;
    setImmediate(pass);
  });
  pass();
  return () => {
    on = false;
    unsubscribe();
    clearTimeout(timer);
  };
};
