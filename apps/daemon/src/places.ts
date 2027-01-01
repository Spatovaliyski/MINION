import { OrcError, type Id } from '@orc/contracts';

/** Who does a piece of work, by the computer it runs on. Null is this one. */
export type PlaceOf<T> = (machineId: Id | null) => T;

/** As long as no other computer takes work. */
export const onlyHere =
  <T>(here: T): PlaceOf<T> =>
  machineId => {
    // Never the local way instead: the folder and the conversation are on the other one, and its commits may not run here.
    if (machineId !== null) throw new OrcError('unavailable', 'The computer that has this work is not connected');
    return here;
  };
