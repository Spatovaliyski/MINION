import type { SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk';
import { quotaWindowSchema, type Ms, type QuotaWindow } from '@orc/contracts';

const WEEK = 7 * 24 * 60;
type Description = Pick<QuotaWindow, 'label' | 'minutes' | 'model'>;
/** The two that count everything on the account. */
const PLAN_WINDOWS: Record<string, Description> = {
  five_hour: { label: '5h', minutes: 300, model: null },
  seven_day: { label: 'weekly', minutes: WEEK, model: null },
};
/** Paid use after the plan's own limits. A budget, not a limit that comes back by itself. */
const PAID = new Set(['overage', 'extra_usage']);

/** "Opus 4.5" is in the names of its models as "opus-4-5". */
const familyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * `seven_day_opus` is the weekly window of Opus. A name that is new to us is read the same way: it
 * is shown, but it doesn't count as a limit of the whole account.
 */
export const describeWindow = (name: string): Description => {
  const known = Object.hasOwn(PLAN_WINDOWS, name) ? PLAN_WINDOWS[name] : undefined;
  if (known) return known;
  const [, base = '', rest = name] = /^(five_hour|seven_day)_(.+)$/.exec(name) ?? [];
  const model = familyOf(rest) || 'other';
  const plan = PLAN_WINDOWS[base];
  return plan ? { ...plan, label: `${plan.label}-${model}`, model } : { label: model, minutes: null, model };
};

/** Both exist on every plan. Reported as unknown when the reply can't be understood. */
export const UNKNOWN_WINDOWS: QuotaWindow[] = Object.values(PLAN_WINDOWS).map(window => ({
  ...window,
  usedPct: null,
  resetsAt: null,
}));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Documented as Unix seconds. A value this large can only be milliseconds already. */
export const fromUnix = (at: unknown): Ms | null =>
  typeof at !== 'number' || !Number.isFinite(at) || at <= 0 ? null : Math.round(at > 1e12 ? at : at * 1000);

export const fromIso = (at: unknown): Ms | null => {
  const ms = typeof at === 'string' ? Date.parse(at) : Number.NaN;
  return Number.isNaN(ms) || ms < 0 ? null : ms;
};

export type UsageReading =
  | { kind: 'windows'; windows: QuotaWindow[] }
  /** The call itself failed for now; an earlier reading is still the best answer. */
  | { kind: 'unavailable' }
  /** The experimental reply no longer looks as expected. */
  | { kind: 'changed' };

/** The reply is experimental, so nothing about its shape is taken for granted. */
export const readUsage = (reply: unknown): UsageReading => {
  if (!isRecord(reply)) return { kind: 'changed' };
  const limits = reply.rate_limits;
  if (limits === null) return reply.rate_limits_available === false ? { kind: 'windows', windows: [] } : { kind: 'unavailable' };
  if (!isRecord(limits)) return { kind: 'changed' };

  const found = new Map<string, QuotaWindow>();
  let odd = false;
  const add = (window: unknown, description: Description) => {
    const { label } = description;
    if (window === null || window === undefined || found.has(label)) return;
    const parsed = quotaWindowSchema.safeParse(
      isRecord(window) && 'utilization' in window
        ? { ...description, usedPct: window.utilization, resetsAt: fromIso(window.resets_at) }
        : null,
    );
    if (parsed.success) found.set(label, parsed.data);
    else {
      odd = true;
      found.set(label, { ...description, usedPct: null, resetsAt: null });
    }
  };

  for (const [name, description] of Object.entries(PLAN_WINDOWS)) add(limits[name], description);
  for (const [name, window] of Object.entries(limits)) {
    if (isRecord(window) && 'utilization' in window && !PAID.has(name)) add(window, describeWindow(name));
  }
  for (const window of Array.isArray(limits.model_scoped) ? limits.model_scoped : []) {
    const name = isRecord(window) && typeof window.display_name === 'string' ? familyOf(window.display_name) : '';
    if (name) add(window, describeWindow(`seven_day_${name}`));
  }
  return found.size === 0 || (odd && [...found.values()].every(window => window.usedPct === null))
    ? { kind: 'changed' }
    : { kind: 'windows', windows: [...found.values()] };
};

/**
 * A notification during a turn. Null when it says nothing about usage: replacing a known
 * number with "unknown" would be a step back. Here `utilization` is a fraction, not a percentage.
 */
export const fromRateLimit = (info: SDKRateLimitInfo): QuotaWindow | null => {
  if (!info.rateLimitType || PAID.has(info.rateLimitType)) return null;
  const used = typeof info.utilization === 'number' && Number.isFinite(info.utilization) && info.utilization >= 0 ? info.utilization * 100 : null;
  const usedPct = info.status === 'rejected' ? Math.max(100, used ?? 100) : used;
  if (usedPct === null) return null;
  return { ...describeWindow(info.rateLimitType), usedPct: Math.round(usedPct * 10) / 10, resetsAt: fromUnix(info.resetsAt) };
};

/** Notifications can leave the reset time out, so the last known one is kept while it still lies ahead. */
export class KnownQuota {
  readonly #windows = new Map<string, QuotaWindow>();

  /** Another login may follow in the same account. */
  forget(accountId: string): void {
    for (const key of [...this.#windows.keys()]) if (key.startsWith(`${accountId}/`)) this.#windows.delete(key);
  }

  merge(accountId: string, window: QuotaWindow, now: Ms): QuotaWindow {
    const key = `${accountId}/${window.label}`;
    const earlier = this.#windows.get(key)?.resetsAt ?? null;
    const merged = window.resetsAt === null && earlier !== null && earlier > now ? { ...window, resetsAt: earlier } : window;
    this.#windows.set(key, merged);
    return merged;
  }
}
