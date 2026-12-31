import { mkdirSync, realpathSync, renameSync } from 'node:fs';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { agentTempName, isAgentTemp, KEEP_AGENT_TEMP_MS, type Id } from '@orc/contracts';
import type { Core } from '../core.ts';
import { measureTree, namesIn, removeTree } from './diskTree.ts';

/** Where the programs of agents run when they have no project, with the temporary files of each account. */
export const scratchFolder = (dataDir: string): string => path.join(dataDir, 'scratch');

export interface AgentTemp {
  /** Everything in the folder that the programs of agents share. */
  measure(signal: AbortSignal): Promise<number>;
  /**
   * Deletes what nothing has changed in for a day, or with `everything` all of it. An account that is
   * in use keeps all of its own. Returns the bytes by folder.
   */
  clean(everything: boolean, signal: AbortSignal): Promise<Map<string, number>>;
}

/** Left when the app ends during a test of the sandbox of Codex. It writes one of them next to its folder. */
const isSandboxTest = (name: string): boolean => name.startsWith('sandbox-check-');

const SANDBOX_LABEL = 'sandbox-check';

/** What it was, before the last `~`. Null for something that a cleanup did not put there. */
const labelIn = (name: string): string | null => {
  const label = /^(.+)~[^~]+$/.exec(name)?.[1];
  return label !== undefined && (isAgentTemp(label) || label === SANDBOX_LABEL) ? label : null;
};

/**
 * What can be deleted as a whole. Claude Code keeps `claude/<working folder>/<session>`, and one
 * session must not keep the files of all the others.
 */
const entriesOf = async (temp: string): Promise<string[]> => {
  const entries: string[] = [];
  for (const name of await namesIn(temp)) {
    const entry = path.join(temp, name);
    if (!/^claude(-\d+)?$/.test(name)) entries.push(entry);
    else {
      for (const place of await namesIn(entry)) {
        const sessions = await namesIn(path.join(entry, place));
        entries.push(...(sessions.length === 0 ? [path.join(entry, place)] : sessions.map(session => path.join(entry, place, session))));
      }
    }
  }
  return entries;
};

export const createAgentTemp = ({ store, clock, newId, dataDir }: Core, isInUse: (accountId: Id) => boolean): AgentTemp => {
  const scratch = scratchFolder(dataDir);
  /** Outside `scratch`, where a sandboxed command of Codex may write. */
  const trash = path.join(dataDir, 'trash');
  /** From the last measurement, so that a cleanup reads again only what looks old. */
  let seen = new Map<string, number>();

  /** Two accounts could share a short name, and then both count. */
  const accountsOf = (name: string): Id[] => store.read.accounts().filter(account => agentTempName(account) === name).map(({ id }) => id);

  /** Agents can write here, so a folder on the way may have become a link to files of the owner. */
  const isInPlace = (folder: string): boolean => realpathSync(folder) === path.join(realpathSync(dataDir), path.relative(dataDir, folder));

  /**
   * In one step, and in the same moment as the caller's look at who is at work: a turn that starts
   * while the files are deleted finds an empty folder instead of files that vanish under it.
   * Fails as a whole while a program has something in it open. The next cleanup tries again.
   */
  const moveAway = (entry: string, label: string): void => {
    try {
      if (!isInPlace(path.dirname(entry))) return;
      mkdirSync(trash, { recursive: true });
      if (!isInPlace(trash)) return;
      renameSync(entry, path.join(trash, `${label}~${newId()}`));
    } catch {
      // In use, or gone.
    }
  };

  const isOld = async (entry: string, signal: AbortSignal): Promise<boolean> => {
    const limit = clock() - KEEP_AGENT_TEMP_MS;
    if ((seen.get(entry) ?? 0) > limit) return false;
    return (await measureTree(entry, signal)).changedAt <= limit;
  };

  return {
    measure: async signal => {
      seen = new Map();
      let bytes = 0;
      for (const name of (await namesIn(scratch)).filter(isAgentTemp)) {
        for (const entry of await entriesOf(path.join(scratch, name))) {
          const size = await measureTree(entry, signal);
          seen.set(entry, size.changedAt);
          bytes += size.bytes;
        }
      }
      const [rest, waiting] = [await measureTree(scratch, signal, new Set(seen.keys())), await measureTree(trash, signal)];
      return bytes + rest.bytes + waiting.bytes;
    },
    clean: async (everything, signal) => {
      for (const name of await namesIn(scratch)) {
        const folder = path.join(scratch, name);
        if (isAgentTemp(name) && accountsOf(name).length > 0) {
          for (const entry of await entriesOf(folder)) {
            // Moving one is not asynchronous, and there can be a hundred thousand of them.
            await breathe();
            signal.throwIfAborted();
            if (accountsOf(name).some(isInUse)) break;
            // Reading it takes a while, so whether the account is in use is asked again.
            if (!everything && !(await isOld(entry, signal))) continue;
            if (!accountsOf(name).some(isInUse)) moveAway(entry, name);
          }
        } else if (isAgentTemp(name)) moveAway(folder, name);
        else if (isSandboxTest(name) && (await isOld(folder, signal))) moveAway(folder, SANDBOX_LABEL);
      }
      for (const name of (await namesIn(dataDir)).filter(isSandboxTest)) {
        if (await isOld(path.join(dataDir, name), signal)) moveAway(path.join(dataDir, name), SANDBOX_LABEL);
      }

      // Also what an earlier cleanup could not finish.
      const freed = new Map<string, number>();
      for (const name of await namesIn(trash)) {
        const label = labelIn(name);
        if (label === null) continue;
        freed.set(label, (freed.get(label) ?? 0) + (await removeTree(path.join(trash, name), signal)));
      }
      return freed;
    },
  };
};
