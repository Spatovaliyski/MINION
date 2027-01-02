import { existsSync } from 'node:fs';
import path from 'node:path';
import { OrcError, type ProgramName, type SettingsPatch } from '@orc/contracts';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { VERSION } from '../version.ts';
import type { Resources } from './resources.ts';
import { readSetup } from './setup.ts';

export interface MachineOptions {
  simulated: boolean;
  /** The owner chose another copy of these programs, or none any more. */
  onPrograms(names: ProgramName[]): void;
}

/** Health, the machine's numbers, what is installed, and settings. */
export const createMachine = (core: Core, resources: Resources, options: MachineOptions): Handlers => {
  const { store, platform, clock } = core;

  const save = (patch: SettingsPatch) => {
    const at = clock();
    return store.tx(w => {
      w.saveSettings(patch);
      const settings = w.settings();
      w.emit({ type: 'settings.updated', payload: { settings }, projectId: null, at });
      return settings;
    });
  };

  return {
    health: () => ({ ok: true, version: VERSION }),
    overview: () => store.read.overview(clock()),
    setup: () => readSetup(core, options.simulated),
    system: async () => {
      const stats = resources.stats();
      if (!stats) throw new OrcError('unavailable', 'The numbers of this computer cannot be read right now');
      const { diskTotal: _, ...shown } = stats;
      const limits = resources.limits();
      const { slots } = store.read.schedulerInput(clock(), limits);
      return { computerName: await platform.computerName(), system: platform.system, version: VERSION, ...shown, slots: { lead: { total: slots.lead.total, inUse: slots.lead.inUse }, worker: slots.worker }, resourceBlock: limits.resourceBlock };
    },
    getSettings: () => store.read.settings(),
    updateSettings: ({ body }) => save({ general: body }),
    updateMachineSettings: async ({ body }) => {
      if (body.phoneAccess !== undefined) throw new OrcError('invalid', 'Phone access is switched on and off with its own button');
      if (body.homeNetwork !== undefined) throw new OrcError('invalid', 'The home network address is switched on and off with its own button');
      if (body.link !== undefined) throw new OrcError('invalid', 'The link to other computers is switched on and off with its own button');
      for (const [name, chosen] of Object.entries(body.programs ?? {})) {
        if (chosen && !(await platform.findProgram(name as ProgramName, chosen))) {
          throw new OrcError('invalid', `There is no working "${name}" at ${chosen}`);
        }
      }
      if (body.worktreesDir && !(path.isAbsolute(body.worktreesDir) && existsSync(body.worktreesDir))) {
        throw new OrcError('invalid', 'The folder for worktrees must be a full path to a folder that exists');
      }
      const before = store.read.settings().machine.programs;
      const settings = save({ machine: body });
      const changed = (Object.keys(before) as ProgramName[]).filter(name => before[name] !== settings.machine.programs[name]);
      if (changed.length > 0) options.onPrograms(changed);
      return settings;
    },
  };
};
