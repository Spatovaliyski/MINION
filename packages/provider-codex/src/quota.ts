import { QUOTA_STOP_PCT, windowCovers, type Ms, type QuotaWindow } from '@orc/contracts';
import type { RateLimitSnapshot, RateLimitWindow } from './protocol.ts';

/** The plan's own limit. The others belong to single models or features. */
const MAIN_LIMIT = 'codex';

const HOUR = 60;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
/** Codex has reported windows a few minutes short of the round number. */
const near = (minutes: number, target: number) => Math.abs(minutes - target) <= 3;

export const labelOf = (minutes: number | null, position: string): string => {
  if (minutes === null) return position;
  if (near(minutes, WEEK)) return 'weekly';
  if (minutes >= 28 * DAY - 3 && minutes <= 31 * DAY + 3) return 'monthly';
  const days = Math.round(minutes / DAY);
  if (days > 0 && near(minutes, days * DAY)) return `${days}d`;
  const hours = Math.round(minutes / HOUR);
  if (hours > 0 && near(minutes, hours * HOUR)) return `${hours}h`;
  return `${minutes}m`;
};

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Which models a limit is about. Codex names it like a model ("GPT-5.3-Codex-Spark"), and that is
 * the id in capitals. With a name nobody knows it covers no model, but it is still shown.
 */
const familyOf = (id: string, { name, model }: Bucket): string | null =>
  id === MAIN_LIMIT ? null : (name?.trim() || model || id).toLowerCase().replace(/\s+/g, '-');

type Position = 'primary' | 'secondary';
interface Bucket {
  name: string | null;
  model: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  spend: RateLimitSnapshot['spend'];
}

const toMs = (seconds: number | null): Ms | null => (seconds !== null && seconds > 0 ? Math.round(seconds * 1000) : null);

/** What is known about one account's limits. Updates from Codex are sparse, so they need the last state. */
export class RateLimits {
  readonly #buckets = new Map<string, Bucket>();

  /** A complete answer. Returns every window in it. */
  replace(snapshots: RateLimitSnapshot[]): QuotaWindow[] {
    this.#buckets.clear();
    return snapshots.flatMap(snapshot => this.merge(snapshot));
  }

  /** A sparse update. Returns only the windows it said something about. */
  merge(update: RateLimitSnapshot): QuotaWindow[] {
    const id = update.limitId ?? MAIN_LIMIT;
    const known = this.#buckets.get(id);
    const mergeWindow = (next: RateLimitWindow | null, last: RateLimitWindow | null | undefined): RateLimitWindow | null => {
      if (!next || !last) return next ?? last ?? null;
      const sameWindow = next.windowDurationMins === null || next.windowDurationMins === last.windowDurationMins;
      if (!sameWindow) return next;
      return {
        usedPercent: next.usedPercent ?? last.usedPercent,
        windowDurationMins: last.windowDurationMins,
        // A fall in usage means the window started again, and the old reset time went with it.
        resetsAt: next.resetsAt ?? ((next.usedPercent ?? 0) < (last.usedPercent ?? 0) ? null : last.resetsAt),
      };
    };
    const bucket: Bucket = {
      name: update.limitName ?? known?.name ?? null,
      model: update.normalModelSlug ?? known?.model ?? null,
      primary: mergeWindow(update.primary, known?.primary),
      secondary: mergeWindow(update.secondary, known?.secondary),
      spend: update.spend ?? known?.spend ?? null,
    };
    this.#buckets.set(id, bucket);
    return this.#windows(id, bucket, { primary: update.primary !== null, secondary: update.secondary !== null, spend: update.spend !== null });
  }

  clear(): void {
    this.#buckets.clear();
  }

  /**
   * When work with `model` can go on after a usage limit: the latest reset among the windows that
   * are used up. Null when none of them says so. The text of the error isn't a dependable source.
   */
  limitReached(model: string | null, now: Ms): { resetsAt: Ms; model: string | null } | null {
    const all = [...this.#buckets].flatMap(([id, bucket]) => this.#windows(id, bucket));
    const main = all.filter(window => window.model === null);
    // Without a chosen model it is most likely the limit that counts everything.
    const groups = model === null ? [main, all] : [all.filter(window => windowCovers(window, model))];
    for (const windows of groups) {
      // The last known number can be slightly older than the refusal.
      for (const limit of [100, QUOTA_STOP_PCT]) {
        const reached = windows.flatMap(({ usedPct, resetsAt, model: family }) =>
          usedPct !== null && usedPct >= limit && resetsAt !== null && resetsAt > now ? [{ resetsAt, model: family }] : [],
        );
        const [last] = reached.sort((a, b) => b.resetsAt - a.resetsAt);
        if (last) return last;
      }
    }
    return null;
  }

  #windows(id: string, bucket: Bucket, include = { primary: true, secondary: true, spend: true }): QuotaWindow[] {
    const model = familyOf(id, bucket);
    const suffix = id === MAIN_LIMIT ? '' : `-${slug(bucket.name ?? id) || 'other'}`;
    const label = (position: Position) => labelOf(bucket[position]?.windowDurationMins ?? null, position);
    const windows: QuotaWindow[] = [];
    for (const position of ['primary', 'secondary'] as const) {
      const window = bucket[position];
      if (!window || !include[position]) continue;
      const clash = position === 'secondary' && bucket.primary !== null && label('primary') === label('secondary');
      const minutes = window.windowDurationMins === null ? null : Math.round(window.windowDurationMins);
      windows.push({
        label: `${label(position)}${clash ? '-2' : ''}${suffix}`,
        minutes: minutes !== null && minutes > 0 ? minutes : null,
        usedPct: window.usedPercent === null ? null : Math.max(0, window.usedPercent),
        resetsAt: toMs(window.resetsAt),
        model,
      });
    }
    if (bucket.spend && include.spend) {
      windows.push({ label: `spend${suffix}`, minutes: null, usedPct: Math.max(0, bucket.spend.usedPercent), resetsAt: toMs(bucket.spend.resetsAt), model });
    }
    return windows;
  }
}
