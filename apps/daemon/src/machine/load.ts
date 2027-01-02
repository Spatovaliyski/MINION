import { MAX_PROCESSOR_NAME, plainNameOf, type MachineLoad } from '@orc/contracts';
import type { Core } from '../core.ts';
import type { Resources } from './resources.ts';

/** What linked computers hear about this one: these numbers and nothing else. Null when it can't be measured. */
export const measureLoad = async ({ store, platform, clock }: Core, resources: Resources): Promise<MachineLoad | null> => {
  const { name, cores } = await platform.processor();
  const stats = resources.stats();
  if (!stats) return null;
  const { cpuPct, ramTotal, ramFree, diskTotal, diskFree } = stats;
  const { inUse, total } = store.read.schedulerInput(clock(), resources.limits()).slots.worker;
  return { processor: plainNameOf(name, MAX_PROCESSOR_NAME, '') || null, cores, cpuPct: Math.round(cpuPct), ramTotal, ramFree, diskTotal, diskFree, workers: { inUse, total } };
};
