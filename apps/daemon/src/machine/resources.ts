import { machineLimits } from '@orc/core';
import { SYSTEM_POLL_MS, type MachineLimits, type MachineStats } from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';

export interface Resources {
  /** The first measurement. Nothing may be dispatched before it. */
  start(): Promise<void>;
  /** At most SYSTEM_POLL_MS old while running. Null when it can't be measured. */
  stats(): MachineStats | null;
  limits(): MachineLimits;
  stop(): void;
}

/**
 * `onChange` is called when work that had to wait may start, or the other way round. `exceededGb` is the
 * limit for the app's own files while they take more than that.
 */
export const createResources = ({ store, platform, dataDir, log }: Core, onChange: () => void, exceededGb: () => number | null): Resources => {
  let latest: MachineStats | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const limits = (): MachineLimits => {
    const { general } = store.read.settings();
    if (latest) return machineLimits(latest, general, exceededGb());
    return {
      leadSlots: general.leadSlots,
      workerSlots: general.workerSlots ?? 1,
      resourceBlock: { code: 'resources', text: 'The free memory and disk space cannot be measured', until: null },
    };
  };

  const measure = async (): Promise<void> => {
    try {
      latest = await platform.resources(dataDir);
    } catch (error) {
      if (latest) log('warn', 'Could not measure memory and disk space', describeError(error));
      latest = null;
    }
  };
  const poll = async (): Promise<void> => {
    if (stopped) return;
    const before = JSON.stringify(limits());
    await measure();
    if (stopped) return;
    if (JSON.stringify(limits()) !== before) onChange();
    timer = setTimeout(poll, SYSTEM_POLL_MS);
    timer.unref();
  };

  return {
    start: async () => {
      await measure();
      timer = setTimeout(poll, SYSTEM_POLL_MS);
      timer.unref();
    },
    stats: () => latest,
    limits,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
};
