import type { LendMode, MachineView } from '@orc/contracts';

/** Still linked, or cut off in a way the owner has to know about. Unlinked ones are kept only for their names. */
export const shownMachines = (machines: readonly MachineView[]): MachineView[] => machines.filter(({ state }) => state !== 'unlinked');

/** Those that could do something. */
export const linkedMachines = (machines: readonly MachineView[]): MachineView[] => shownMachines(machines).filter(({ state }) => state !== 'key_copied');

/** What it does for this computer. Nothing until it has said so. */
export const offeredBy = ({ offer }: MachineView): LendMode => offer?.mode ?? 'off';

/** Two can help each other, so both can be true. */
export const partsOf = (machine: MachineView): ('helper' | 'main')[] => [
  ...(offeredBy(machine) === 'off' ? [] : (['helper'] as const)),
  ...(machine.lending.mode === 'off' ? [] : (['main'] as const)),
];
