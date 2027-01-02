import { spawn } from 'node:child_process';
import type { WindowsHelper } from './windowsHelper.ts';

/** `mains`: only as long as the computer isn't on its battery. */
export type Awake = 'off' | 'mains' | 'on';

/** Nothing tells our helper on Windows that somebody pulled the plug. */
const LOOK_EVERY_MS = 60_000;

/** -i: no sleep for lack of use. -s: no sleep at all, which macOS heeds only on mains power. -w ends it together with this process, however that ends. */
export const caffeinateArgs = (awake: Exclude<Awake, 'off'>, pid: number): string[] => [awake === 'on' ? '-i' : '-s', '-w', String(pid)];

export interface KeepAwakeDeps {
  /** Null on a Mac. */
  helper: Pick<WindowsHelper, 'setAwake'> | null;
  start?(exe: string, args: string[]): { kill(): unknown };
  onProblem(awake: Awake, error: Error): void;
}

/** Counts who wants the computer to stay awake, and asks the system for the most that any of them wants. */
export const createKeepAwake = ({ helper, start, onProblem }: KeepAwakeDeps) => {
  const users: Record<Exclude<Awake, 'off'>, number> = { on: 0, mains: 0 };
  let now: Awake = 'off';
  let caffeinate: { kill(): unknown } | null = null;
  let looking: NodeJS.Timeout | undefined;

  const startCaffeinate =
    start ??
    ((exe: string, args: string[]) => {
      const child = spawn(exe, args, { stdio: 'ignore' });
      child.on('error', error => onProblem(now, error));
      child.unref();
      return child;
    });

  const apply = (): void => {
    const wanted: Awake = users.on > 0 ? 'on' : users.mains > 0 ? 'mains' : 'off';
    if (wanted === now) return;
    now = wanted;
    if (helper) {
      const tell = () => void helper.setAwake(wanted).catch((error: Error) => onProblem(wanted, error));
      clearInterval(looking);
      looking = wanted === 'mains' ? setInterval(tell, LOOK_EVERY_MS).unref() : undefined;
      return tell();
    }
    const before = caffeinate;
    // The new one first, so that there is no moment in which the Mac could fall asleep.
    caffeinate = wanted === 'off' ? null : startCaffeinate('/usr/bin/caffeinate', caffeinateArgs(wanted, process.pid));
    before?.kill();
  };

  return ({ onlyOnMains = false }: { onlyOnMains?: boolean } = {}): (() => void) => {
    const kind = onlyOnMains ? 'mains' : 'on';
    users[kind]++;
    apply();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      users[kind]--;
      apply();
    };
  };
};
