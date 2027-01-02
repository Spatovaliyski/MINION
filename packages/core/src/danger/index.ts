import type { CheckCommand } from '@orc/contracts';
import { CommandCheck } from './check.ts';
import type { Surroundings } from './places.ts';

export type { Surroundings };
export { createHarmlessCheck } from './harmless.ts';

/**
 * The check that every command of an agent goes through before it runs, in every mode. It reads the
 * text and nothing else: what a script or a program does that the command starts, it can't see. So it
 * catches accidents and plain attempts, and is no wall against somebody who wants around it.
 */
export const createCommandCheck =
  (world: Surroundings): CheckCommand =>
  command =>
    new CommandCheck(world, command).result();
