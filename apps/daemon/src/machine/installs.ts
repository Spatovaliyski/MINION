import { OrcError, type InstallableName, type InstallView, type ProviderId } from '@orc/contracts';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';

export interface InstallsParts {
  core: Core;
  /** Whether a turn, check or sign-in of an account of this provider is going on. */
  isInUse(name: ProviderId): boolean;
  /** Ends what still runs of a program although nobody works with it. */
  release(name: ProviderId): Promise<void>;
  /** Another copy counts from now on, or none. */
  onChange(name: InstallableName): void;
}

export interface Installs {
  handlers: Handlers;
  /** Deletes older versions and what the last run left. Only before agents run. */
  start(): Promise<void>;
  /** Ends the running install and deletes what it had fetched. */
  stop(): Promise<void>;
}

/** Installing Git and the programs of the agents for the owner, and removing those of the agents again. */
export const createInstalls = ({ core: { platform, newId, log }, isInUse, release, onChange }: InstallsParts): Installs => {
  let current: { view: InstallView; stopping: AbortController; done: Promise<void> } | null = null;

  const run = async (view: InstallView, signal: AbortSignal): Promise<void> => {
    const result = await platform.installProgram(view.name, { signal, onProgress: (phase, receivedBytes) => Object.assign(view, { phase, receivedBytes }) });
    if (result.ok) {
      log('info', 'Installed a program', { name: view.name, version: view.version });
      view.state = 'done';
      onChange(view.name);
      return;
    }
    if (!signal.aborted) log('warn', 'A program could not be installed', { name: view.name, version: view.version, problem: result.problem, detail: result.detail });
    Object.assign(view, { state: 'failed', problem: result.problem });
  };

  const stop = async (): Promise<void> => {
    const ending = current;
    ending?.stopping.abort();
    await ending?.done;
  };

  return {
    handlers: {
      startInstall: ({ body: { name } }) => {
        if (current?.view.state === 'installing') throw new OrcError('busy', 'Another program is being installed. Wait for it or stop it first');
        const wanted = platform.programPackage(name);
        if (!wanted) throw new OrcError('unavailable', 'There is no version of this program for this computer');
        const view: InstallView = { id: newId(), name, version: wanted.version, state: 'installing', phase: 'downloading', receivedBytes: 0, totalBytes: wanted.downloadBytes, problem: null };
        const stopping = new AbortController();
        current = { view, stopping, done: run(view, stopping.signal) };
        return view;
      },
      getInstall: () => ({ install: current?.view ?? null }),
      stopInstall: async ({ params: { id } }) => {
        const ending = current;
        // A page that was left open may still mean an older one.
        if (ending?.view.id !== id) return { ok: true };
        await stop();
        // Somebody may have started the next one while this one ended.
        if (current === ending) current = null;
        return { ok: true };
      },
      removeProgram: async ({ params: { name } }) => {
        if (current?.view.state === 'installing' && current.view.name === name) throw new OrcError('busy', 'This program is being installed. Stop that first');
        if (isInUse(name)) throw new OrcError('busy', 'An agent works with this program. Try again when it is done');
        await release(name);
        await platform.removeProgram(name);
        onChange(name);
        return { ok: true };
      },
    },
    start: async () => {
      try {
        await platform.tidyPrograms();
      } catch (error) {
        log('warn', 'Older programs could not be deleted yet', describeError(error));
      }
    },
    stop,
  };
};
