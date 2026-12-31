import { APP_NAME, MIN_FREE_DISK_BYTES, MIN_FREE_RAM_BYTES, workerSlots, type GeneralSettings, type MachineLimits, type MachineStats } from '@orc/contracts';

const GB = 1024 ** 3;

/**
 * What the machine allows right now. The text names the thresholds and not the measured values:
 * those change with every poll, and each change of a wait reason becomes an event.
 */
export const machineLimits = (
  stats: Pick<MachineStats, 'ramFree' | 'ramOurs' | 'diskFree'>,
  /** What the owner set. */
  slots: Pick<GeneralSettings, 'leadSlots' | 'workerSlots'>,
  /** The owner's limit for the files of the app, while they take more than that. */
  exceededGb: number | null = null,
): MachineLimits => {
  const low = [
    stats.diskFree < MIN_FREE_DISK_BYTES && `less than ${MIN_FREE_DISK_BYTES / GB} GB of disk space is free`,
    stats.ramFree < MIN_FREE_RAM_BYTES && `less than ${MIN_FREE_RAM_BYTES / GB} GB of memory is free`,
    exceededGb !== null && `the files of ${APP_NAME} take more than ${exceededGb} GB`,
  ].filter(text => text !== false);
  return {
    leadSlots: slots.leadSlots,
    workerSlots: workerSlots(stats, slots.workerSlots, slots.leadSlots),
    resourceBlock: low.length === 0 ? null : { code: 'resources', text: `No new work starts while ${low.join(' and ')}`, until: null },
  };
};
