import { APP_SLUG, type GatesPort, type Platform, type ProcOwner } from '@orc/contracts';
import type { MachineLock } from './lock.ts';
import { createOutput } from './output.ts';

export type GateResult = Awaited<ReturnType<GatesPort['run']>>;
export type GateOptions = Parameters<GatesPort['run']>[1] & {
  /** True when another exclusive gate has to finish first, false when it has. The time limit of the gate starts after that. */
  onQueue?: (isWaiting: boolean) => void;
};
export type CommandOptions = Omit<GateOptions, 'gateRunId'>;

/** A line from the project's configuration: one of the gates, or the setup of a new worktree. */
export interface ProjectCommand {
  /** As the messages in the log call it. */
  name: 'gate' | 'setup';
  run: string;
  timeoutSec: number;
  /** Set when only one such command may run on this computer at a time. */
  lock: MachineLock | null;
  owner: ProcOwner;
}

/** Names under which providers and this app keep keys and settings. A command runs code an agent wrote. */
const SECRETS = new RegExp(`^(ANTHROPIC|CLAUDE|OPENAI|CODEX|ORC|${APP_SLUG})(_|$)|^(CLAUDECODE|AWS_BEARER_TOKEN_BEDROCK)$`, 'i');

const withoutSecrets = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).filter(([name]) => !SECRETS.test(name)));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const createRunner =
  ({ platform, maxLogBytes }: { platform: Platform; maxLogBytes: number }) =>
  async ({ name, run, timeoutSec, lock, owner }: ProjectCommand, { cwd, env, logPath, signal, onQueue }: CommandOptions): Promise<GateResult> => {
    const output = createOutput(logPath, maxLogBytes);
    let release: (() => void) | null = null;
    let finished = false;
    const end = (status: GateResult['status'], exitCode: number | null, note: string | null): GateResult => {
      finished = true;
      return { status, exitCode, tail: output.finish(note) };
    };
    const aborted = () => end('aborted', null, `The ${name} was stopped`);

    try {
      if (lock) {
        let waits = false;
        release = await lock.acquire(signal, () => {
          waits = true;
          output.note('Waiting for another exclusive gate to finish');
          onQueue?.(true);
        });
        if (waits) onQueue?.(false);
        if (!release) return aborted();
      }
      if (signal.aborted) return aborted();

      const managed = platform.shell(run, {
        cwd,
        // Unattended: CI stops watch modes and keeps test runners from writing new snapshots.
        env: platform.minimalEnv({ CI: 'true', ...withoutSecrets(env) }),
        owner,
      });
      managed.onStdout(output.stdout);
      managed.onStderr(output.stderr);
      // Nobody is there to answer a question.
      managed.stdin.end();

      let stopped: 'timeout' | 'aborted' | null = null;
      let stopping: Promise<string | null> | null = null;
      let giveUp = () => {};
      // A tree that can't be killed must not keep the caller waiting for its exit.
      const unstoppable = new Promise<{ code: null; signal: null }>(resolve => {
        giveUp = () => resolve({ code: null, signal: null });
      });
      const kill = () =>
        (stopping ??= managed.kill().then(
          () => null,
          (error: unknown) => {
            giveUp();
            return messageOf(error);
          },
        ));
      const stop = (why: 'timeout' | 'aborted') => {
        stopped ??= why;
        void kill();
      };
      const onAbort = () => stop('aborted');
      const timer = setTimeout(() => stop('timeout'), timeoutSec * 1000);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();

      const exit = await Promise.race([managed.exit, unstoppable]);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      // Also after a normal exit: something left running could still change the worktree or hold a port.
      const survivors = await kill();
      const left = survivors === null ? '' : ` Some of its processes could not be stopped: ${survivors}`;

      // `stopped` is set from callbacks, which the compiler does not follow.
      const why = (stopped as 'timeout' | 'aborted' | null) ?? (signal.aborted ? 'aborted' : null);
      if (why === 'timeout') return end('timeout', null, `The ${name} took longer than ${timeoutSec} s and was stopped.${left}`);
      if (why === 'aborted') return end('aborted', null, `The ${name} was stopped.${left}`);
      if ('error' in exit && exit.error !== undefined) return end('failed', null, `${exit.error}.${left}`);
      if (survivors !== null) return end('failed', exit.code, left.trim());
      return end(exit.code === 0 ? 'passed' : 'failed', exit.code, exit.code === null ? `Ended by the signal ${exit.signal}` : null);
    } finally {
      release?.();
      if (!finished) output.finish(null);
    }
  };
