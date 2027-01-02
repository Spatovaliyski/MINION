import type { Id, Log, MachineLoad } from '@orc/contracts';
import { describeError } from '../log.ts';

/** After so many that did not come, the last one says nothing about now. */
const MAX_MISSED = 3;

export interface LoadsParts {
  /** Of this computer. */
  measure(): Promise<MachineLoad | null>;
  /** Those that can hear it now. */
  connected(): Id[];
  send(machineId: Id, load: MachineLoad): void;
  log: Log;
  everyMs: number;
}

export interface Loads {
  start(): void;
  stop(): void;
  /** One has just connected: it hears this at once, and what it said before is old. */
  greet(machineId: Id): void;
  heard(machineId: Id, load: MachineLoad): void;
  /** What it said last. Null when that is too old. */
  of(machineId: Id): MachineLoad | null;
}

/** How busy the linked computers are. Kept in memory only: written down, it would be a write to the disk every few seconds. */
export const createLoads = ({ measure, connected, send, log, everyMs }: LoadsParts): Loads => {
  const known = new Map<Id, { load: MachineLoad; at: number }>();
  let timer: NodeJS.Timeout | undefined;

  const tell = async (isMeant: (id: Id) => boolean): Promise<void> => {
    if (!connected().some(isMeant)) return;
    const load = await measure();
    // Measuring takes a moment, in which one can have gone.
    if (load) for (const id of connected().filter(isMeant)) send(id, load);
  };
  const say = (isMeant: (id: Id) => boolean): void =>
    void tell(isMeant).catch(error => log('warn', 'Linked computers could not hear how busy this one is', describeError(error)));

  return {
    start: () => {
      clearInterval(timer);
      timer = setInterval(() => say(() => true), everyMs);
      timer.unref();
    },
    stop: () => {
      clearInterval(timer);
      known.clear();
    },
    greet: machineId => {
      known.delete(machineId);
      say(id => id === machineId);
    },
    heard: (machineId, load) => void known.set(machineId, { load, at: performance.now() }),
    of: machineId => {
      const said = known.get(machineId);
      return said && performance.now() - said.at < MAX_MISSED * everyMs ? said.load : null;
    },
  };
};
