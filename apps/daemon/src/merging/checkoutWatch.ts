import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { OrcError, type Id, type Ms } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';

const FIRST_LOOK_MS: Ms = 5_000;
const MAX_LOOK_MS: Ms = 5 * 60_000;

const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

interface Blocked {
  /** Empty while the owner is in the middle of a rebase or merge there. */
  files: string[];
  checkout: string;
  branch: string;
}

/** Notices when the owner has cleared up what kept a merge out of the checkout, without trying the merge itself. */
export interface CheckoutWatch {
  /** Whether the owner has a rebase, merge, cherry-pick or revert of `branch` to finish in this checkout. */
  isUnfinished(checkout: string, branch: string): Promise<boolean>;
  add(taskId: Id, blocked: Blocked): Promise<void>;
  /** Those of these tasks whose way looks clear now. Each is named once, and the others are kept for later. */
  cleared(isWanted: (taskId: Id) => boolean): Promise<Id[]>;
  forget(taskId: Id): void;
}

export const createCheckoutWatch = ({ clock }: Pick<Core, 'clock'>, git: Git): CheckoutWatch => {
  const blocked = new Map<Id, Blocked & { hidden: ReadonlySet<string>; lookAt: Ms }>();
  /** How often a merge was blocked. Each time it looks clear and isn't, the next look comes later. */
  const times = new Map<Id, number>();

  const isUnfinished = async (checkout: string, branch: string): Promise<boolean> => {
    // A rebase is on no branch until it ends.
    if ((await git.inspect(checkout))?.currentBranch !== branch) return true;
    for (const ref of IN_PROGRESS) {
      const isThere = await git.head(checkout, ref).then(
        () => true,
        (error: unknown) => {
          if (error instanceof OrcError && error.code === 'not_found') return false;
          throw error;
        },
      );
      if (isThere) return true;
    }
    return false;
  };

  /** Files that Git ignores, such as the owner's .env: they don't show in its status, so only the disk can tell. */
  const hiddenIn = async ({ files, checkout }: Blocked): Promise<Set<string>> => {
    const { dirty } = await git.status(checkout);
    const head = await git.head(checkout);
    const hidden = new Set<string>();
    for (const file of files) if (!dirty.includes(file) && (await git.readFileAt(checkout, head, file)) === null) hidden.add(file);
    return hidden;
  };

  const isClear = async ({ files, checkout, branch, hidden }: Blocked & { hidden: ReadonlySet<string> }): Promise<boolean> => {
    // Other uncommitted files may stay for ever. If one of them is in the way, the next try names it.
    if (files.length === 0) return !(await isUnfinished(checkout, branch));
    const { dirty } = await git.status(checkout);
    for (const file of files) {
      if (dirty.includes(file)) return false;
      if (hidden.has(file) && (await lstat(path.join(checkout, file)).catch(() => null)) !== null) return false;
    }
    return true;
  };

  return {
    isUnfinished,
    add: async (taskId, found) => {
      const count = times.get(taskId) ?? 0;
      times.set(taskId, count + 1);
      const lookAt = clock() + Math.min(FIRST_LOOK_MS * 2 ** count, MAX_LOOK_MS);
      blocked.set(taskId, { ...found, hidden: await hiddenIn(found).catch(() => new Set<string>()), lookAt });
    },
    cleared: async isWanted => {
      const clear: Id[] = [];
      for (const [taskId, entry] of blocked) {
        if (!isWanted(taskId)) continue;
        // One that can't be read now, such as a drive that was taken out, is looked at again.
        const left = entry.lookAt - clock();
        // More than it can be means that the clock has been set back.
        if ((left > 0 && left <= MAX_LOOK_MS) || !(await isClear(entry).catch(() => false))) continue;
        blocked.delete(taskId);
        clear.push(taskId);
      }
      return clear;
    },
    forget: taskId => {
      blocked.delete(taskId);
      times.delete(taskId);
    },
  };
};
