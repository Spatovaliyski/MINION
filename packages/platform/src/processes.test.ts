import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Managed, ProcessChange, ProcRef } from '@orc/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startManaged } from './managed.ts';
import { createPlatform } from './platform.ts';
import { createWindowsHelper } from './windowsHelper.ts';
import { forceKill, isRunning, SCRIPTS, waitUntil } from './testing/tree.ts';

const platform = createPlatform();
const env = platform.minimalEnv();
const node = process.execPath;
let folder: string;
/** Ended by reference and not by pid: on a busy computer Windows gives a pid to another program within seconds. */
const toClean: Managed[] = [];
// Starting three programs after each other can take many seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

beforeAll(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'orc test čšž Жук 猫-'));
});
afterEach(async () => {
  await Promise.all(toClean.splice(0).map(managed => managed.kill().catch(() => {})));
});
afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const options = () => ({ cwd: folder, env, owner: { kind: 'gate' as const } });

const text = (managed: Managed) => {
  const output = { out: '', err: '' };
  const decoders = [new TextDecoder(), new TextDecoder()] as const;
  managed.onStdout(chunk => (output.out += decoders[0].decode(chunk, { stream: true })));
  managed.onStderr(chunk => (output.err += decoders[1].decode(chunk, { stream: true })));
  return output;
};

/** Starts one of the scripts and waits for the pids it prints. */
const startTree = async (script: string, ...args: string[]) => {
  const managed = platform.spawn(node, ['-e', script, ...args], options());
  toClean.push(managed);
  const output = text(managed);
  await waitUntil(() => output.out.includes('\n'), 30_000);
  const pids = JSON.parse(output.out) as number[];
  return { managed, pids };
};

describe('spawn', () => {
  it('passes arguments, folder and environment on exactly, with spaces and other alphabets', async () => {
    const args = ['two words', 'čšž "quoted" 猫', '', 'a&b|c%PATH%', 'ends with \\'];
    const managed = platform.spawn(node, ['-p', 'JSON.stringify([process.argv.slice(1), process.cwd(), process.env.ORC_TEST])', '--', ...args], {
      ...options(),
      env: { ...env, ORC_TEST: 'Жук' },
    });
    const output = text(managed);
    expect(await managed.exit).toEqual({ code: 0, signal: null });
    expect(JSON.parse(output.out)).toEqual([args, folder, 'Жук']);
  });

  it('starts a program whose own path has spaces and other alphabets', async () => {
    const copy = path.join(folder, `my nóde 猫${path.extname(node)}`);
    copyFileSync(node, copy);
    const managed = platform.spawn(copy, ['-p', '1+1'], options());
    const output = text(managed);
    expect((await managed.exit).code).toBe(0);
    expect(output.out.trim()).toBe('2');
  });

  it('adds nothing of our own environment', async () => {
    process.env.ORC_SECRET_FOR_TEST = 'secret';
    try {
      const managed = platform.spawn(node, ['-p', 'process.env.ORC_SECRET_FOR_TEST'], options());
      const output = text(managed);
      await managed.exit;
      expect(output.out.trim()).toBe('undefined');
    } finally {
      delete process.env.ORC_SECRET_FOR_TEST;
    }
  });

  it('keeps output for a callback that comes later and delivers everything before the exit', async () => {
    const managed = platform.spawn(node, ['-e', 'process.stdout.write("x".repeat(3_000_000)); console.error("problem")'], options());
    await new Promise(resolve => setTimeout(resolve, 300));
    const output = text(managed);
    await managed.exit;
    expect(output.out.length).toBe(3_000_000);
    expect(output.err).toBe('problem\n');
  });

  it('delivers the last output even when the event loop was blocked during the exit', async () => {
    const managed = platform.spawn(node, ['-e', 'console.log("first"); console.log("y".repeat(40_000))'], options());
    const output = text(managed);
    await waitUntil(() => output.out !== '');
    const until = Date.now() + 1_000;
    while (Date.now() < until);
    await managed.exit;
    expect(output.out.length).toBe('first\n'.length + 40_001);
  });

  it('connects stdin', async () => {
    const managed = platform.spawn(node, ['-e', 'process.stdin.pipe(process.stdout)'], options());
    const output = text(managed);
    managed.stdin.write('one ');
    managed.stdin.write(new TextEncoder().encode('dva č'));
    managed.stdin.end();
    await managed.exit;
    expect(output.out).toBe('one dva č');
    expect(() => managed.stdin.write('late')).not.toThrow();
  });

  it('says why a program could not be started, without throwing', async () => {
    const missing = platform.spawn(path.join(folder, 'missing.exe'), [], options());
    expect(missing.ref).toBeNull();
    expect(await missing.exit).toMatchObject({ code: null, error: expect.stringContaining('missing.exe') });
    await missing.kill();

    const nowhere = platform.spawn(node, [], { ...options(), cwd: path.join(folder, 'nowhere') });
    expect((await nowhere.exit).error).toContain('nowhere');
  });

  it('survives a subscriber that fails when a process ends', async () => {
    const warnings: string[] = [];
    const listen = (warning: Error) => void warnings.push(warning.message);
    process.on('warning', listen);
    const unsubscribe = platform.onProcess(({ change }) => {
      if (change === 'exited') throw new Error('database is locked');
    });
    expect((await platform.spawn(node, ['-e', ''], options()).exit).code).toBe(0);
    unsubscribe();
    await waitUntil(() => warnings.length > 0);
    process.off('warning', listen);
    expect(warnings.join()).toContain('database is locked');
  });

  it('reports owned processes only', async () => {
    const changes: ProcessChange[] = [];
    const unsubscribe = platform.onProcess(change => changes.push(change));
    const managed = platform.spawn(node, ['-e', ''], { ...options(), owner: { kind: 'setup', turnId: 't1' } });
    expect(changes).toEqual([{ change: 'started', ref: managed.ref, owner: { kind: 'setup', turnId: 't1' } }]);
    await managed.exit;
    await platform.spawn(node, ['-e', ''], { ...options(), owner: null }).exit;
    expect(changes.slice(1)).toEqual([{ change: 'exited', ref: managed.ref }]);
    unsubscribe();
    await platform.spawn(node, ['-e', ''], options()).exit;
    expect(changes).toHaveLength(2);
  });
});

describe('shell', () => {
  it('runs every line or none, because a skipped line of a gate would look like a passed one', async () => {
    const managed = platform.shell('echo one\nexit 5', options());
    const output = text(managed);
    const exit = await managed.exit;
    if (process.platform === 'win32') expect([exit, output.out, managed.ref]).toEqual([{ code: null, signal: null, error: expect.stringContaining('one line') }, '', null]);
    else expect(exit.code).toBe(5);
  });

  const runLine = async (line: string, cwd = folder) => {
    const managed = platform.shell(line, { ...options(), cwd });
    const output = text(managed);
    return { ...(await managed.exit), ...output };
  };

  it('returns the exit code of the line', async () => {
    expect((await runLine('exit 7')).code).toBe(7);
    expect((await runLine(`"${node}" -e "process.exit(3)"`)).code).toBe(3);
    expect((await runLine('this-command-does-not-exist')).code).not.toBe(0);
  });

  it('understands operators, quotes and other alphabets', async () => {
    const file = path.join(folder, 'my script čš.js');
    writeFileSync(file, 'console.log(process.argv[2])');
    expect((await runLine(`"${node}" "my script čš.js" "Жук & čšž" && echo done`)).out.replaceAll('\r', '')).toBe('Жук & čšž\ndone\n');
    expect((await runLine(`"${node}" -e "process.exit(1)" || echo rescued`)).out.trim()).toBe('rescued');
  });

  it.runIf(process.platform === 'win32')('gives programs a console that expects UTF-8', async () => {
    expect((await runLine('chcp')).out).toContain('65001');
  });

  it('keeps stdout and stderr apart', async () => {
    const result = await runLine('echo out&& echo err>&2');
    expect(result.out.trim()).toBe('out');
    expect(result.err.trim()).toBe('err');
  });
});

describe('kill', () => {
  it('ends a whole tree', async () => {
    const { managed, pids } = await startTree(SCRIPTS.tree);
    expect(pids.map(isRunning)).toEqual([true, true, true]);
    await managed.kill();
    expect(pids.map(isRunning)).toEqual([false, false, false]);
    await managed.exit;
  });

  it('finds a grandchild whose parent ended long ago', async () => {
    const { managed, pids } = await startTree(SCRIPTS.brokenChain);
    expect(pids.map(isRunning)).toEqual([true, false, true]);
    await managed.kill();
    expect(pids.map(isRunning)).toEqual([false, false, false]);
  });

  it('finds what is left after the root itself has exited', async () => {
    const { managed, pids } = await startTree(SCRIPTS.brokenChain, 'exit');
    expect((await managed.exit).code).toBe(0);
    expect(isRunning(pids[2]!)).toBe(true);
    await managed.kill();
    expect(isRunning(pids[2]!)).toBe(false);
  });

  it('leaves other processes alone', async () => {
    const [one, other] = [await startTree(SCRIPTS.tree), await startTree(SCRIPTS.tree)];
    await one.managed.kill();
    expect(other.pids.map(isRunning)).toEqual([true, true, true]);
    await other.managed.kill();
  });

  it('leaves the browser alone that a sign-in opened, also after a crash', async () => {
    const managed = platform.spawn(node, ['-e', SCRIPTS.brokenChain], { ...options(), owner: { kind: 'sign_in' } });
    toClean.push(managed);
    const output = text(managed);
    await waitUntil(() => output.out.includes('\n'), 30_000);
    const [login, , browser] = JSON.parse(output.out) as [number, number, number];
    try {
      await managed.kill();
      expect([login, browser].map(isRunning)).toEqual([false, true]);
      expect((await createPlatform().reap([managed.ref!])).killed).toEqual([]);
      expect(isRunning(browser)).toBe(true);
    } finally {
      forceKill([browser]);
    }
  });

  it('ends the root itself when the process list does not show it', async () => {
    const managed = startManaged(node, ['-e', 'setTimeout(() => {}, 60_000)'], { cwd: folder, env, detached: false, onStarted: () => {}, onExited: () => {}, killTree: async () => {} });
    toClean.push(managed);
    await managed.kill();
    expect(isRunning(managed.ref!.pid)).toBe(false);
  });

  it('ends the root also when the rest of the tree resists, and still says so', async () => {
    const killTree = () => Promise.reject(new Error('refused'));
    const managed = startManaged(node, ['-e', 'setTimeout(() => {}, 60_000)'], { cwd: folder, env, detached: false, onStarted: () => {}, onExited: () => {}, killTree });
    toClean.push(managed);
    await expect(managed.kill()).rejects.toThrow('refused');
    await managed.exit;
  });

  it('does the work once for calls that overlap', async () => {
    let calls = 0;
    const killTree = async () => void (calls += 1);
    const managed = startManaged(node, ['-e', 'setTimeout(() => {}, 60_000)'], { cwd: folder, env, detached: false, onStarted: () => {}, onExited: () => {}, killTree });
    toClean.push(managed);
    await Promise.all([managed.kill(), managed.kill(), managed.kill()]);
    expect(calls).toBe(1);
  });

  it('can be repeated, and does nothing after a normal end', async () => {
    const managed = platform.spawn(node, ['-e', ''], options());
    await managed.exit;
    await Promise.all([managed.kill(), managed.kill()]);
  });

  it('does not wait for a descendant that keeps the output open', async () => {
    const { managed, pids } = await startTree(SCRIPTS.holdsPipe);
    const startedAt = Date.now();
    expect((await managed.exit).code).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(isRunning(pids[1]!)).toBe(true);
    await managed.kill();
    expect(isRunning(pids[1]!)).toBe(false);
  });
});

describe('reap', () => {
  it('leaves a process alone that has the pid but not the start time', async () => {
    const { managed, pids } = await startTree(SCRIPTS.tree);
    const old: ProcRef = { ...managed.ref!, startedAt: '1700000000000-1700000000001', marker: 'an-older-one' };
    expect(await createPlatform().reap([old])).toEqual({ killed: [], notOurs: [pids[0]] });
    expect(pids.map(isRunning)).toEqual([true, true, true]);
    await managed.kill();
  });

  it('ignores processes that are gone', async () => {
    const managed = platform.spawn(node, ['-e', ''], options());
    await managed.exit;
    // The console host of a program can outlive it for a moment.
    await managed.kill();
    expect(await platform.reap([managed.ref!])).toEqual({ killed: [], notOurs: [] });
    expect(await platform.reap([])).toEqual({ killed: [], notOurs: [] });
  });

  it('ends what survived a crash of the daemon', async () => {
    const script = path.join(folder, 'broken chain.cjs');
    writeFileSync(script, SCRIPTS.brokenChain);
    const daemon = nodeSpawn(node, [path.join(import.meta.dirname, 'testing/daemon.ts'), `"${node}" "${script}"`], {
      cwd: folder,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const daemonEnded = new Promise(resolve => daemon.once('exit', resolve));
    let printed = '';
    daemon.stdout.on('data', chunk => (printed += chunk));
    await waitUntil(() => printed.includes('\n'), 30_000);
    daemon.kill('SIGKILL');
    await daemonEnded;
    const { ref, pids } = JSON.parse(printed) as { ref: ProcRef; pids: number[] };
    const orphan = pids[2]!;
    expect(isRunning(orphan)).toBe(true);

    const { killed, notOurs } = await createPlatform().reap([ref]);
    expect(killed).toContain(orphan);
    expect(notOurs).toEqual([]);
    expect(isRunning(orphan)).toBe(false);
  });
});

describe('exec', () => {
  const run = (code: string, more: Partial<Parameters<typeof platform.exec>[2]> = {}) =>
    platform.exec(node, ['-e', code], { cwd: folder, env, timeoutMs: 10_000, ...more });

  it('returns output, input and exit code', async () => {
    const result = await run('process.stdin.pipe(process.stdout); console.error("e"); process.exitCode = 2', { input: 'vhod č' });
    expect(result).toEqual({ code: 2, signal: null, stdout: 'vhod č', stderr: 'e\n', timedOut: false, truncated: false });
  });

  it('cuts long output between characters and lets the program finish', async () => {
    const result = await run('process.stdout.write("č".repeat(500_000))', { maxBytes: 1001 });
    expect(result).toMatchObject({ code: 0, stdout: 'č'.repeat(500), truncated: true });
  });

  it('ends the whole tree at the timeout', async () => {
    const result = await run(SCRIPTS.tree, { timeoutMs: 4_000 });
    const pids = JSON.parse(result.stdout) as number[];
    expect(result.timedOut).toBe(true);
    expect(pids.map(isRunning)).toEqual([false, false, false]);
  });

  it('stops on abort, also when that came first', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const startedAt = Date.now();
    expect(await run('setTimeout(() => {}, 9000)', { signal: controller.signal })).toMatchObject({ timedOut: false });
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect((await run('', { signal: AbortSignal.abort() })).error).toBeDefined();
  });

  it('never rejects', async () => {
    expect(await platform.exec('no-such-program', [], { cwd: folder, env, timeoutMs: 1_000 })).toMatchObject({ code: null, error: expect.any(String) });
  });
});

describe('resources', () => {
  it('measures the machine and our processes, descendants included', async () => {
    const before = await platform.resources(path.join(folder, 'not', 'there', 'yet'));
    const { managed, pids } = await startTree(SCRIPTS.tree);
    const during = await platform.resources(folder);
    await managed.kill();
    const after = await platform.resources(folder);

    expect(before.cpuPct).toBeGreaterThanOrEqual(0);
    expect(before.cpuPct).toBeLessThanOrEqual(100);
    expect(before.diskFree).toBeGreaterThan(0);
    expect(before.diskFree).toBeLessThan(before.diskTotal);
    expect(before.ramFree).toBeLessThan(before.ramTotal);
    // Three Node processes need well over 20 MB each.
    expect(during.ramOurs - before.ramOurs).toBeGreaterThan(pids.length * 20 * 1024 * 1024);
    expect(after.ramOurs).toBeLessThan(during.ramOurs);
  });

  it('knows the processor, with its cores and not its threads', async () => {
    const { name, cores } = await platform.processor();
    expect(name).toBe(os.cpus()[0]!.model.trim());
    expect(cores).toBeGreaterThan(0);
    expect(cores).toBeLessThanOrEqual(os.cpus().length);
  });
});

it.runIf(process.platform === 'win32')('gives its Windows helper priority, so that a busy computer does not delay a kill', async () => {
  const helper = createWindowsHelper(process.env.SystemRoot!);
  const own = (await helper.snapshot()).filter(({ ppid }) => ppid === process.pid);
  expect(own.map(({ pid }) => os.getPriority(pid))).toContain(os.constants.priority.PRIORITY_HIGH);
});

it.runIf(process.platform === 'win32')('has its Windows helper keep the computer awake in each way', async () => {
  const helper = createWindowsHelper(process.env.SystemRoot!);
  for (const awake of ['mains', 'on', 'mains', 'off'] as const) await expect(helper.setAwake(awake)).resolves.toBeUndefined();
  // All of that by one that still runs: a source that doesn't compile answers nothing.
  expect(await helper.cores()).toBeGreaterThan(0);
});

it('lets Node end while it is idle, and takes its helper along', async () => {
  // As .ts, Node would look for a package.json in every folder above and warn about one without a type.
  const file = path.join(folder, 'idle.mts');
  mkdirSync(folder, { recursive: true });
  const index = new URL('./index.ts', import.meta.url).href;
  writeFileSync(
    file,
    `import { createPlatform } from ${JSON.stringify(index)};
     const platform = createPlatform();
     const release = platform.keepAwake();
     await platform.spawn(process.execPath, ['-e', ''], { cwd: '.', env: platform.minimalEnv(), owner: { kind: 'gate' } }).exit;
     console.log((await platform.reap([{ pid: 1, startedAt: '1-2', marker: 'x' }])).killed.length);
     release();`,
  );
  const result = await platform.exec(node, [file], { cwd: folder, env, timeoutMs: 12_000 });
  expect(result).toMatchObject({ code: 0, stdout: '0\n', stderr: '', timedOut: false });
});
