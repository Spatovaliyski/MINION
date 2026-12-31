/**
 * Cloning a project for the owner. Git writes into a folder with a name of its own, which gets the
 * wanted name only when everything is there, so a clone that fails or is stopped leaves nothing.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { APP_SLUG, OrcError, type CloneProblem, type CloneView, type ErrorCode } from '@orc/contracts';
import { cloneAddressProblem, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { redact } from '../redact.ts';
import { folderForClones, isPrivate } from './ownFolder.ts';

/** How the folder starts that Git writes into. Nothing else is ever deleted here. */
const PART = `.${APP_SLUG}-clone-`;
/** Virus scanners hold on to new files for a moment, and Windows then refuses the new name. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_WAIT_MS = 5_000;

export interface Cloning {
  handlers: Handlers;
  /** Deletes what a clone of the last run left, after its programs are gone. */
  start(): Promise<void>;
  /** Ends the running clone and deletes what it had fetched. */
  stop(): Promise<void>;
}

const refusal = (code: ErrorCode, reason: CloneProblem['reason'], message: string): OrcError => new OrcError(code, message, { reason, detail: null } satisfies CloneProblem);

/** One part of a path that every system takes, and that isn't hidden. */
export const isFolderName = (name: string): boolean =>
  name !== '' && !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !name.startsWith('.') && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);

const isTaken = (file: string): boolean => lstatSync(file, { throwIfNoEntry: false }) !== undefined;

export const createCloning = ({ platform, newId, log, dataDir, store }: Core, git: Pick<Git, 'clone'>): Cloning => {
  /** One small file for each, so that a crash can't leave a part that nobody knows. */
  const notes = path.join(dataDir, 'clones');
  let current: { view: CloneView; stopping: AbortController; done: Promise<void> } | null = null;

  const noteOf = (part: string): string => path.join(notes, `${path.basename(part)}.json`);
  /**
   * Deletes what is left of a clone, and its note. Never fails, or a drive that is gone or locked
   * would end the app. The note stays then, so the next start tries again.
   */
  const discard = async (part: string): Promise<void> => {
    try {
      if (isTaken(part)) await platform.removeDir(part, path.dirname(part));
      rmSync(noteOf(part), { force: true });
    } catch (error) {
      log('warn', 'What an unfinished clone left could not be deleted yet', { dir: part, ...describeError(error) });
    }
  };

  /** False when something of that name has appeared in the meantime. */
  const rename = async (part: string, folder: string): Promise<boolean> => {
    const giveUp = Date.now() + RENAME_WAIT_MS;
    for (;;) {
      if (isTaken(folder)) return false;
      try {
        renameSync(part, folder);
        return true;
      } catch (error) {
        if (!HELD.has((error as NodeJS.ErrnoException).code ?? '') || Date.now() > giveUp) throw error;
        await sleep(100);
      }
    }
  };

  const run = async (view: CloneView, address: string, part: string, signal: AbortSignal): Promise<void> => {
    let problem: CloneProblem | null = null;
    try {
      const result = await git.clone(address, part, { signal, onProgress: (phase, percent) => Object.assign(view, { phase, percent }) });
      if (!result.ok) problem = { reason: result.reason, detail: result.detail && redact(result.detail) };
      else if (!(await rename(part, view.folder))) problem = { reason: 'exists', detail: null };
    } catch (error) {
      log('warn', 'A clone failed inside MINION', describeError(error));
      problem = { reason: 'failed', detail: null };
    }
    await discard(part);
    Object.assign(view, { state: problem ? 'failed' : 'done', problem, percent: null });
  };

  const stop = async (): Promise<void> => {
    const ending = current;
    ending?.stopping.abort();
    await ending?.done;
  };

  return {
    handlers: {
      startClone: ({ body: { address, parent, name } }) => {
        if (current?.view.state === 'cloning') throw new OrcError('busy', 'Another project is being cloned. Wait for it or stop it first');
        // What the redaction takes for a secret must not be written into the clone's configuration.
        const wrong = cloneAddressProblem(address) ?? (redact(address) === address ? null : 'credentials');
        if (wrong === 'credentials') throw refusal('invalid', wrong, 'Take the password or token out of the address. Your own Git setup signs you in');
        if (wrong) throw refusal('invalid', wrong, 'This is not the address of a Git repository on a server');
        if (!path.isAbsolute(parent) || !statSync(parent, { throwIfNoEntry: false })?.isDirectory() || isPrivate(parent, platform.dataDir())) {
          throw refusal('invalid', 'folder', 'A project cannot be cloned into this folder');
        }
        if (!isFolderName(name)) throw refusal('invalid', 'name', 'This is not a name for a folder');
        const folder = path.join(parent, name);
        if (isTaken(folder)) throw refusal('conflict', 'exists', 'There is something of this name already');

        const id = newId();
        const part = path.join(parent, `${PART}${id.slice(0, 8)}`);
        mkdirSync(notes, { recursive: true });
        // On the disk before the folder is.
        writeFileSync(noteOf(part), JSON.stringify({ part }), { flush: true });
        try {
          mkdirSync(part);
        } catch {
          rmSync(noteOf(part), { force: true });
          throw refusal('invalid', 'folder', 'Nothing can be written into this folder');
        }
        const view: CloneView = { id, folder, address, parent, name, state: 'cloning', phase: 'connecting', percent: null, problem: null };
        const stopping = new AbortController();
        current = { view, stopping, done: run(view, address, part, stopping.signal) };
        return view;
      },
      getClone: () => ({ clone: current?.view ?? null, parent: folderForClones(store.read.projects().map(({ rootPath }) => rootPath), platform.dataDir()) }),
      stopClone: async ({ params: { id } }) => {
        const ending = current;
        // A page that was left open may still mean an older one.
        if (ending?.view.id !== id) return { ok: true };
        await stop();
        // Somebody may have started the next one while this one ended.
        if (current === ending) current = null;
        return { ok: true };
      },
    },
    start: async () => {
      mkdirSync(notes, { recursive: true });
      for (const name of readdirSync(notes)) {
        const file = path.join(notes, name);
        let part: unknown;
        try {
          ({ part } = JSON.parse(readFileSync(file, 'utf8')) as { part?: unknown });
        } catch {
          // Cut off while it was written, and only after that is the folder made.
        }
        try {
          if (typeof part === 'string' && path.basename(part).startsWith(PART) && lstatSync(part, { throwIfNoEntry: false })?.isDirectory()) await discard(part);
          else rmSync(file, { force: true });
        } catch (error) {
          log('warn', 'A note about an unfinished clone stays for the next start', { file, ...describeError(error) });
        }
      }
    },
    stop,
  };
};
