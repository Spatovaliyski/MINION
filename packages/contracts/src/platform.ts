import type { Id, Ms, ProviderId } from './common.ts';
import type { Log } from './provider.ts';
import type { MachineSystem } from './link.ts';
import type { Editor, FolderEntry } from './opening.ts';
import type { InstallableName, InstallPhase, InstallProblem, ProgramPackage } from './installing.ts';

export type ProgramName = 'git' | 'claude' | 'codex' | 'tailscale';

export interface ProgramInfo {
  /** The real executable. On Windows never a .cmd shim, which Node can't start directly. */
  path: string;
  version: string;
  /** setting: chosen by the owner. own: installed by this app. app: the copy managed by the Claude app. */
  source: 'setting' | 'own' | 'system' | 'app';
}

export type ProcessKind = 'claude' | 'codex' | 'gate' | 'setup' | 'sign_in';

/** Enough to recognise a process after a restart. Both strings are opaque outside packages/platform. */
export interface ProcRef {
  pid: number;
  /** Rules out another process that got the same pid later. */
  startedAt: string;
  marker: string;
}

export interface ProcOwner {
  kind: ProcessKind;
  accountId?: Id;
  turnId?: Id;
  gateRunId?: Id;
}

export interface SpawnOptions {
  cwd: string;
  /** The complete environment. Nothing is added from process.env except what the system itself forces. */
  env: Record<string, string>;
  /** Null only for short helper commands that need no cleanup after a crash. */
  owner: ProcOwner | null;
}

export interface Exit {
  code: number | null;
  signal: string | null;
  /** Set when the program could not be started at all. */
  error?: string;
}

export interface Managed {
  /** Null when the program could not be started; `exit` then says why. */
  ref: ProcRef | null;
  stdin: { write(data: string | Uint8Array): void; end(): void };
  /** Output that arrives before the first callback is kept for it. */
  onStdout(callback: (chunk: Uint8Array) => void): void;
  onStderr(callback: (chunk: Uint8Array) => void): void;
  /** Never rejects. Resolves after the output was delivered, even if a descendant keeps the pipe open. */
  exit: Promise<Exit>;
  /** Ends the whole tree, also when the root has already exited. Resolves when it is gone. */
  kill(): Promise<void>;
}

export interface PtyOptions {
  /** An absolute path. The name of the folder is never part of a command. */
  cwd: string;
  columns: number;
  rows: number;
  /** What the program writes for its screen, with the codes in it, and never half a character. */
  onData(text: string): void;
}

/** A shell with a screen of its own. The owner types into it, and nobody else. */
export interface Pty {
  /** Such as "PowerShell" or "zsh". */
  shell: string;
  write(text: string): void;
  /** The last size counts. Ignored after the end. */
  resize(columns: number, rows: number): void;
  /** The program waits too, as soon as what the system keeps for it is full. */
  pause(): void;
  resume(): void;
  /** Never rejects. Resolves after the last output, with 128 and the signal when one ended it, as shells say it. */
  exit: Promise<number>;
  /** Ends everything that was started in it, also when the shell has already exited. Resolves when it is gone. */
  kill(): Promise<void>;
}

export interface CommandResult extends Exit {
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Output was cut at `maxBytes`. */
  truncated: boolean;
}

export interface MachineStats {
  cpuPct: number;
  ramTotal: number;
  ramFree: number;
  /** Used by processes this app started, descendants included. */
  ramOurs: number;
  diskFree: number;
  /** Of the same disk. */
  diskTotal: number;
}

export interface Processor {
  /** As the maker calls it. Can be empty. */
  name: string;
  /** Real ones, not threads. Null when the system doesn't say. */
  cores: number | null;
}

/** `detail` is for the log. */
export type InstallResult = { ok: true } | { ok: false; problem: InstallProblem; detail: string | null };

export type ProcessChange = { change: 'started'; ref: ProcRef; owner: ProcOwner } | { change: 'exited'; ref: ProcRef };

/** The only package that may ask which operating system this is. */
export interface Platform {
  /** `~/.minion` unless the caller configured another folder. Contains no spaces of its own. */
  dataDir(): string;
  /** As its owner named it. Never rejects. */
  computerName(): Promise<string>;
  /** To tell other computers what this one is, never to decide anything by it. */
  readonly system: MachineSystem;
  /** What other devices in the same network find this computer by, before ".local". */
  localName(): Promise<string>;
  /** Claude Code can sandbox shell commands here. False on native Windows, where approvals are the only protection. */
  readonly claudeSandbox: boolean;
  /** `override` is the path from the settings; when set, nothing else is tried. */
  findProgram(name: ProgramName, override?: string | null): Promise<ProgramInfo | null>;
  /** The version of a program that this app was tested with and can install. Null where there is none for this computer. */
  programPackage(name: InstallableName): ProgramPackage | null;
  /**
   * Downloads it into the data folder, checks it and tries it. `findProgram` finds it only when all
   * of that worked. On a Mac, Git comes from Apple, whose window asks the owner. Never rejects. One
   * at a time.
   */
  installProgram(name: InstallableName, options: { signal: AbortSignal; onProgress(phase: InstallPhase, receivedBytes: number): void }): Promise<InstallResult>;
  /** Deletes the copies this app installed. Throws `busy` while one of them runs, and then it is still there. */
  removeProgram(name: ProviderId): Promise<void>;
  /** Deletes older versions and what an install left that was cut off. Only while no agent runs. */
  tidyPrograms(): Promise<void>;
  /**
   * What programs need to run, built from an allowlist. Never contains provider secrets or the app's
   * own. `signIn` adds what leads to the owner's SSH keys, for what the owner does in person, such as
   * cloning. Never for agents.
   */
  minimalEnv(extra?: Record<string, string>, options?: { signIn?: boolean }): Record<string, string>;

  spawn(exe: string, args: string[], options: SpawnOptions): Managed;
  /**
   * Takes PATH and the other variables that `minimalEnv` passes on from the owner's shell, and nothing else: an app opened from the Finder
   * has none of them. From then on `shell` also asks it again, see there. `isNow`: at once, and resolves when that is done. Does nothing
   * on Windows, where every program has them. Values never get into the log.
   */
  followShell(options: { log: Log; isNow: boolean }): Promise<void>;
  /**
   * Runs a user command line: cmd.exe /d /s /c on Windows, /bin/sh -c elsewhere. When the setup or a gate of a project ends with 127, so
   * without finding a program, the owner's shell is asked again, at most once a minute. If it says something new, the line runs once more.
   */
  shell(line: string, options: SpawnOptions): Managed;
  /** A short command to completion. Never rejects; kills the tree on timeout. */
  exec(
    exe: string,
    args: string[],
    options: { cwd: string; env: Record<string, string>; timeoutMs: number; input?: string; maxBytes?: number; signal?: AbortSignal },
  ): Promise<CommandResult>;
  /**
   * Reports each owned process, so that one subscriber can record them all in the store.
   * Returns the function that unsubscribes.
   */
  onProcess(callback: (change: ProcessChange) => void): () => void;
  /** Kills only what still matches, including descendants whose parent is gone. Leaves `notOurs` alone. */
  reap(refs: ProcRef[]): Promise<{ killed: number[]; notOurs: number[] }>;

  resources(diskPath: string): Promise<MachineStats>;
  /** Asked for once, because it never changes. Never rejects. */
  processor(): Promise<Processor>;
  /** Retries while Windows still holds files open. Throws unless `path` lies inside `parent`. */
  removeDir(path: string, parent: string): Promise<void>;
  /** Creates it, readable only for this user where the system supports that. */
  privateDir(path: string): Promise<void>;
  /** In the owner's browser. Only http and https. */
  openUrl(url: string): Promise<void>;
  /** Those that are on this computer, in the order of `editorSchema`. */
  findEditors(): Editor[];
  /**
   * Opens a folder in a program that belongs to the owner: it gets the owner's own environment without anything of this
   * app, is not recorded, and goes on when this app ends. `unavailable` when the program isn't there.
   */
  openFolder(folder: string, entry: FolderEntry): Promise<void>;
  /** Opens a visible terminal window that runs this command. */
  openTerminal(exe: string, args: string[], options: { cwd: string; env: Record<string, string> }): Promise<void>;
  /**
   * The owner's shell, inside this app. It gets the owner's own environment as `openFolder` does, and is recorded and
   * ended as a program of this app. `unavailable` when it can't be started.
   */
  openShell(options: PtyOptions): Promise<Pty>;
  /**
   * Returns the function that lets the computer sleep again. `onlyOnMains`: not at the expense of the battery. On Windows it can take a
   * minute until a pulled plug is noticed.
   */
  keepAwake(options?: { onlyOnMains?: boolean }): () => void;
}

/** Shared so that fakes and the real clock are interchangeable in tests. */
export type Clock = () => Ms;
