import { OrcError, type Id, type Ms, type ProviderAdapter, type ProviderId, type TaskRecord, type Writer } from '@orc/contracts';
import type { Workspace } from './tasks/workspace.ts';

/** Who does a piece of work, by the computer it runs on. Null is this one. */
export type PlaceOf<T> = (machineId: Id | null) => T;

/** What a turn needs of a provider. */
export type TurnProviders = Record<ProviderId, Pick<ProviderAdapter, 'run'>>;

/** The work of a task is no longer on the other computer, for a reason that lies with that one and not with the work. The task goes back to the queue. */
export class NotThere extends OrcError {
  /** refused: it didn't take the task, so nothing of it is there. lost: it is gone, or has taken itself back. */
  readonly why: 'refused' | 'lost';
  constructor(why: 'refused' | 'lost') {
    super('unavailable', why === 'refused' ? 'The other computer has no room for this now' : 'The computer that worked on this is no longer there for it');
    this.why = why;
  }
}

/** The app closes before the other computer has answered. Nothing is decided, and the next start goes on with it. */
export class NotNow extends OrcError {
  constructor() {
    super('unavailable', 'The app was closed');
  }
}

/** The tasks that this computer has others work on. */
export interface Elsewhere {
  /** In the transaction that starts a task there. `isFirst`: it had no folder and no conversation there before. */
  given(w: Writer, task: TaskRecord, isFirst: boolean, at: Ms): void;
  /** Whether nothing was there before a task was last given away, so that it need not stay with that computer. */
  isFirst(taskId: Id): boolean;
  workspace: Workspace;
  providers: TurnProviders;
}

/** `elsewhere`: null while this computer is not linked with any. */
export const placesOf =
  <T>(here: T, elsewhere: () => T | null): PlaceOf<T> =>
  machineId => {
    if (machineId === null) return here;
    const there = elsewhere();
    // Never the local way instead: the folder and the conversation are on the other one, and its commits may not run here.
    if (!there) throw new NotThere('lost');
    return there;
  };
