import { z } from 'zod';
import { allowedHostSchema } from './access.ts';
import { MAX_LENT_SLOTS } from './link.ts';
import { DEFAULT_COMMAND_MINUTES, DEFAULT_DISK_LIMIT_GB, DEFAULT_LEAD_SLOTS } from './limits.ts';

// The patch schemas are derived from these, so they must not contain defaults: Zod fills a
// default in for a missing key, and saving one setting would reset all the others.

export const generalSettingsSchema = z.strictObject({
  /** Null: worked out from memory, see `workerSlots`. */
  workerSlots: z.number().int().min(1).max(8).nullable(),
  /** How many projects can have their Manager at work at the same time. */
  leadSlots: z.number().int().min(1).max(4),
  sessionAffinityMinutes: z.number().int().min(0).max(300),
  /** Keep the computer awake while agents run. */
  keepAwake: z.boolean(),
  /** For everything the app keeps itself: folders of tasks, temporary files, logs, its database. Null: no limit. */
  diskLimitGb: z.number().int().min(5).max(2000).nullable(),
  /** How long one command of a worker may run. */
  commandMinutes: z.number().int().min(5).max(600),
});
export type GeneralSettings = z.infer<typeof generalSettingsSchema>;

const programPathsSchema = z.strictObject({
  git: z.string().min(1).nullable(),
  claude: z.string().min(1).nullable(),
  codex: z.string().min(1).nullable(),
  tailscale: z.string().min(1).nullable(),
});

/** Settings that decide what runs on the PC and who can reach it. Changed only on the PC itself. */
export const machineSettingsSchema = z.strictObject({
  /** Null: find it automatically. */
  programs: programPathsSchema,
  allowedHosts: z.array(allowedHostSchema).max(10),
  /** Null: inside the data folder. */
  worktreesDir: z.string().min(1).nullable(),
  /** Set by the phone access routes. The daemon opens its remote port only while this is on. */
  phoneAccess: z.boolean(),
  /** Set by the home network routes. Nothing listens outside this PC while it is off. */
  homeNetwork: z.boolean(),
  /** Set by the link routes. No other computer running MINION gets in while it is off. */
  link: z.boolean(),
  /** The most agents and checks that run here at the same time for all linked computers together, and the only limit for them. Part of the worker slots, not on top of them. */
  linkSlots: z.number().int().min(1).max(MAX_LENT_SLOTS),
});
export type MachineSettings = z.infer<typeof machineSettingsSchema>;

export const settingsSchema = z.object({ general: generalSettingsSchema, machine: machineSettingsSchema });
export type Settings = z.infer<typeof settingsSchema>;

export const generalSettingsPatchSchema = generalSettingsSchema.partial();
export const machineSettingsPatchSchema = machineSettingsSchema
  .extend({ programs: programPathsSchema.partial() })
  .partial();
export interface SettingsPatch {
  general?: z.infer<typeof generalSettingsPatchSchema>;
  machine?: z.infer<typeof machineSettingsPatchSchema>;
}

export const DEFAULT_SETTINGS: Settings = {
  general: { workerSlots: null, leadSlots: DEFAULT_LEAD_SLOTS, sessionAffinityMinutes: 30, keepAwake: true, diskLimitGb: DEFAULT_DISK_LIMIT_GB, commandMinutes: DEFAULT_COMMAND_MINUTES },
  machine: { programs: { git: null, claude: null, codex: null, tailscale: null }, allowedHosts: [], worktreesDir: null, phoneAccess: false, homeNetwork: false, link: false, linkSlots: 1 },
};
