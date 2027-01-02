import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { APP_NAME, DATA_FOLDER, OrcError, type CommandResult, type Managed, type Platform, type ProcessChange, type Processor, type ProcOwner, type ProcRef, type SpawnOptions } from '@orc/contracts';
import { createAgentInstaller } from './agentInstaller.ts';
import { AGENT_PACKAGES } from './agentPackages.ts';
import { createKeepAwake } from './awake.ts';
import { launch, macosTerminalCommand, openUrlCommand, terminalScript, windowsTerminalCommand } from './desktop.ts';
import { buildEnv, envValue, type Os } from './environment.ts';
import { privateDir, removeDir } from './folders.ts';
import { neverStarted, startManaged } from './managed.ts';
import { macosTable, stopTrees, treesIn, windowsTable } from './processTable.ts';
import { isRootOnly, type TreeRoot } from './processTree.ts';
import { createOpener, ownerEnv } from './opening.ts';
import { createOwnerShell, withSecondTry } from './ownerShell.ts';
import { findShell, shellEnv, startPty } from './pty.ts';
import { createProgramFinder, ownGitFolder, ownVersions } from './programs.ts';
import { createCpuMeter, diskSpace, freeMemory, macosCores } from './resources.ts';
import { createWindowsHelper, HelperError } from './windowsHelper.ts';

export interface PlatformOptions {
  /** Wins over ORC_DATA_DIR, which wins over DATA_FOLDER in the home folder. */
  dataDir?: string;
}

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
/** The page asks for the name every few seconds, and it can be changed while this runs. */
const NAME_MS = 60_000;

const thisSystem = (): Os => {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  throw new OrcError('unavailable', `${APP_NAME} runs on Windows and macOS, not on ${process.platform}`);
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Keeps the first `maxBytes`, without half a character at the end. */
const collect = (maxBytes: number) => {
  const decoder = new StringDecoder('utf8');
  let text = '';
  let room = maxBytes;
  let truncated = false;
  return {
    add: (chunk: Uint8Array) => {
      if (chunk.byteLength > room) truncated = true;
      text += decoder.write(Buffer.from(chunk.subarray(0, room)));
      room -= Math.min(room, chunk.byteLength);
    },
    text: () => (truncated ? text : text + decoder.end()),
    isTruncated: () => truncated,
  };
};

export const createPlatform = (options: PlatformOptions = {}): Platform => {
  const system = thisSystem();
  const windows = system === 'windows';
  const systemRoot = envValue(system, process.env, 'SystemRoot') ?? 'C:\\Windows';
  const system32 = (file: string) => path.win32.join(systemRoot, 'System32', file);
  const dataDir = path.resolve(options.dataDir || process.env.ORC_DATA_DIR || path.join(os.homedir(), DATA_FOLDER));

  const helper = windows ? createWindowsHelper(systemRoot) : null;
  const table = helper ? windowsTable(helper) : macosTable();
  const cpuPct = createCpuMeter();
  const subscribers = new Set<(change: ProcessChange) => void>();
  /** Owned processes, kept after their exit for as long as descendants of them may be left. */
  const owned = new Map<string, TreeRoot>();

  const report = (change: ProcessChange) => {
    for (const subscriber of [...subscribers]) subscriber(change);
  };
  const programsDir = path.join(dataDir, 'programs');
  // So that agents and checks find `git` too, on a computer that has no other one.
  const gitFolders = (): string[] => ownVersions(programsDir, 'git').slice(0, 1).map(({ folder }) => ownGitFolder(folder));
  const minimalEnv: Platform['minimalEnv'] = (extra, options) => buildEnv(system, process.env, extra, { ...options, folders: gitFolders() });

  const killTree = async (ref: ProcRef, exitedMs: () => number | undefined, afterFirstRequest?: () => void) => {
    const stop: typeof table.stop = async (processes, force) => {
      await table.stop(processes, force);
      afterFirstRequest?.();
    };
    try {
      await stopTrees({ ...table, stop }, () => [{ ref, exitedMs: exitedMs() }]);
    } catch (error) {
      if (!(error instanceof HelperError) || exitedMs() !== undefined) throw error;
      // Without the helper, for example where a policy blocks it, Windows can still end what hangs together.
      process.emitWarning(`${error.message}. Used taskkill, which misses descendants whose parent is gone.`);
      await launch({ exe: system32('taskkill.exe'), args: ['/PID', String(ref.pid), ...(isRootOnly(ref) ? [] : ['/T']), '/F'] }, { env: minimalEnv() });
    }
  };

  const recorder = (owner: ProcOwner | null) => ({
    onStarted: (ref: ProcRef) => {
      if (!owner) return;
      owned.set(ref.marker, { ref });
      report({ change: 'started', ref, owner });
    },
    onExited: (ref: ProcRef) => {
      const root = owned.get(ref.marker);
      if (!root) return;
      root.exitedMs = Date.now();
      report({ change: 'exited', ref });
    },
  });

  const start = (exe: string, args: string[], { cwd, env, owner }: SpawnOptions, verbatim = false): Managed => {
    if (owner) helper?.warmUp();
    return startManaged(exe, args, {
      cwd,
      env,
      verbatim,
      rootOnly: owner?.kind === 'sign_in',
      // On macOS the child leads its own process group, which marks its descendants.
      detached: !windows,
      killTree,
      ...recorder(owner),
    });
  };

  const exec: Platform['exec'] = async (exe, args, { cwd, env, timeoutMs, input, maxBytes = DEFAULT_MAX_BYTES, signal }) => {
    const stdout = collect(maxBytes);
    const stderr = collect(maxBytes);
    const result = (rest: Pick<CommandResult, 'code' | 'signal' | 'error' | 'timedOut'>): CommandResult => ({
      ...rest,
      stdout: stdout.text(),
      stderr: stderr.text(),
      truncated: stdout.isTruncated() || stderr.isTruncated(),
    });
    if (signal?.aborted) return result({ code: null, signal: null, error: 'Cancelled before it started', timedOut: false });

    const managed = start(exe, args, { cwd, env, owner: null });
    managed.onStdout(stdout.add);
    managed.onStderr(stderr.add);
    if (input !== undefined) managed.stdin.write(input);
    managed.stdin.end();

    let timedOut = false;
    let stopping: Promise<string | null> | null = null;
    let giveUp = () => {};
    // A tree that can't be killed must not keep the caller waiting for its exit.
    const unstoppable = new Promise<{ code: null; signal: null }>(resolve => {
      giveUp = () => resolve({ code: null, signal: null });
    });
    const stop = () => {
      stopping ??= managed.kill().then(
        () => null,
        (error: unknown) => {
          giveUp();
          return messageOf(error);
        },
      );
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    const exit = await Promise.race([managed.exit, unstoppable]);
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    const error = (stopping && (await stopping)) ?? ('error' in exit ? exit.error : undefined);
    return result({ ...exit, timedOut, ...(error === undefined ? {} : { error }) });
  };

  let processor: Promise<Processor> | undefined;
  const readProcessor = async (): Promise<Processor> => {
    const cores = await (helper ? helper.cores() : macosCores()).catch(() => 0);
    return { name: os.cpus()[0]?.model.trim() ?? '', cores: Number.isInteger(cores) && cores > 0 ? cores : null };
  };

  const ramOurs = async (): Promise<number> => {
    if (owned.size === 0) return 0;
    try {
      const snapshot = await table.snapshot();
      let sum = 0;
      const counted = new Set<number>();
      for (const [marker, root] of [...owned]) {
        const tree = treesIn(table, snapshot, [root]);
        if (tree.length === 0 && root.exitedMs !== undefined) owned.delete(marker);
        for (const { pid, memory } of tree) {
          if (!counted.has(pid)) sum += memory;
          counted.add(pid);
        }
      }
      return sum;
    } catch (error) {
      // Zero is the careful answer: it leads to fewer agents at once, not more.
      process.emitWarning(`Could not measure the memory of running agents: ${messageOf(error)}`);
      return 0;
    }
  };

  const findProgram = createProgramFinder({
    system,
    env: process.env,
    home: os.homedir(),
    programsDir,
    run: (exe, args, { cwd, extraEnv, timeoutMs }) => exec(exe, args, { cwd, env: minimalEnv(extraEnv), timeoutMs }),
  });

  const keepAwake = createKeepAwake({
    helper,
    onProblem: (awake, error) => process.emitWarning(`Could not ${awake === 'off' ? 'let the computer sleep again' : 'keep the computer awake'}: ${error.message}`),
  });

  const ownerShell = createOwnerShell({
    env: process.env,
    ask: windows
      ? null
      : // -i, because many installers write only to the file that is read for a terminal.
        (line, timeoutMs) => exec(findShell({ system, env: process.env, systemRoot }).exe, ['-ilc', line], { cwd: os.homedir(), env: ownerEnv(process.env), timeoutMs }),
  });

  /** One of the names that a Mac has: `ComputerName` is what its owner wrote, `LocalHostName` what is left of that in a network. */
  const macName = async (kind: 'ComputerName' | 'LocalHostName'): Promise<string | null> => {
    const { code, stdout } = await exec('/usr/sbin/scutil', ['--get', kind], { cwd: os.homedir(), env: minimalEnv(), timeoutMs: 5000 });
    return code === 0 && stdout.trim() !== '' ? stdout.trim() : null;
  };
  let named: { at: number; name: Promise<string> } | null = null;

  return {
    dataDir: () => dataDir,
    system,
    claudeSandbox: system === 'macos',
    computerName: () => {
      if (!named || performance.now() - named.at > NAME_MS) {
        // The host name of a Mac can come from the router.
        const given = windows ? Promise.resolve(null) : macName('ComputerName');
        named = { at: performance.now(), name: given.then(name => name ?? os.hostname().replace(/\.local$/, '')) };
      }
      return named.name;
    },
    localName: async () => {
      if (windows) return os.hostname();
      // macOS announces a name of its own, while the host name can come from the router.
      return (await macName('LocalHostName')) ?? os.hostname();
    },
    findProgram,
    ...createAgentInstaller({ system, systemRoot, dir: programsDir, packages: AGENT_PACKAGES, exec, minimalEnv, findProgram }),
    minimalEnv,
    followShell: ownerShell.follow,
    spawn: (exe, args, spawnOptions) => start(exe, args, spawnOptions),
    shell: (line, spawnOptions) => {
      if (!windows) {
        const run = (env: Record<string, string>) => start('/bin/sh', ['-c', line], { ...spawnOptions, env });
        const { owner, env } = spawnOptions;
        if (owner?.kind !== 'setup' && owner?.kind !== 'gate') return run(env);
        return withSecondTry(run(env), async () => {
          const newer = await ownerShell.newer(env, minimalEnv);
          return newer && run(newer);
        });
      }
      // cmd.exe silently ignores everything after the first line, so a gate would pass without its tests.
      if (/[\r\n]/.test(line.trim())) return neverStarted('On Windows a command must be one line. Join several with &&.');
      return (
        // Many programs write in the code page of their console, which is this hidden one, and we read UTF-8.
        // cmd.exe itself asks for it only once, so its own echo and dir keep the old one.
        start(system32('cmd.exe'), ['/d', '/s', '/c', `""${system32('chcp.com')}" 65001 >nul & ${line.trim()}"`], spawnOptions, true)
      );
    },
    exec,
    onProcess: callback => {
      subscribers.add(callback);
      return () => void subscribers.delete(callback);
    },
    reap: async refs => {
      if (refs.length === 0) return { killed: [], notOurs: [] };
      const roots = refs.map((ref): TreeRoot => owned.get(ref.marker) ?? { ref });
      const { first, killed } = await stopTrees(table, () => roots);
      const strangers = refs.filter(({ pid }) => !killed.includes(pid) && first.some(info => info.pid === pid));
      return { killed, notOurs: strangers.map(({ pid }) => pid) };
    },
    resources: async diskPath => {
      const [cpu, ramFree, ours, disk] = await Promise.all([cpuPct(), freeMemory(system), ramOurs(), diskSpace(diskPath)]);
      return { cpuPct: cpu, ramTotal: os.totalmem(), ramFree, ramOurs: ours, diskFree: disk.free, diskTotal: disk.total };
    },
    processor: () => (processor ??= readProcessor()),
    removeDir,
    privateDir: folder => privateDir(folder, system, systemRoot),
    openUrl: async url => launch(openUrlCommand(url, system, systemRoot), { env: ownerEnv(process.env) }),
    ...createOpener({ system, env: process.env, systemRoot, home: os.homedir() }),
    openTerminal: async (exe, args, { cwd, env }) => {
      if (windows) {
        const command = windowsTerminalCommand(exe, args, systemRoot);
        await launch(command, { cwd, env: { ...env, ...command.env } });
      } else {
        await launch(macosTerminalCommand(terminalScript(exe, args, { cwd, env })), { cwd, env });
      }
    },
    openShell: options => {
      helper?.warmUp();
      // The database has no kind of its own for it, and only how it ends depends on the kind: with its whole tree.
      return startPty({ ...options, system, shell: findShell({ system, env: process.env, systemRoot }), env: shellEnv(system, process.env), killTree, ...recorder({ kind: 'setup' }) });
    },
    keepAwake,
  };
};
