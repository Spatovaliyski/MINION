import { z } from 'zod';
import { msSchema } from './common.ts';

export const quotaWindowSchema = z.object({
  /** '5h', 'weekly', 'weekly-opus'. Identifies the window within one account. */
  label: z.string().min(1),
  minutes: z.number().int().positive().nullable(),
  /** Null means unknown, which is never the same as 0. */
  usedPct: z.number().min(0).nullable(),
  resetsAt: msSchema.nullable(),
  /**
   * Set when the window counts only one model family, such as 'opus': lower case, and part of
   * the ids of its models. Null counts everything on the account.
   */
  model: z.string().min(1).nullable(),
});
export type QuotaWindow = z.infer<typeof quotaWindowSchema>;

export const quotaReadingSchema = quotaWindowSchema.extend({
  observedAt: msSchema,
  /** Which provider call or notification it came from. */
  source: z.string(),
});
export type QuotaReading = z.infer<typeof quotaReadingSchema>;

/**
 * Whether work with this model uses the window up. Without a chosen model nobody knows which one
 * the provider takes, so every window counts.
 */
export const windowCovers = (window: Pick<QuotaWindow, 'model'>, model: string | null): boolean =>
  window.model === null || model === null || model.toLowerCase().includes(window.model);
