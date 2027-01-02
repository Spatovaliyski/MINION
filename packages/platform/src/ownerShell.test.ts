import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Exit, Log, Managed } from '@orc/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ASK_COMMAND, createOwnerShell, variablesIn, withSecondTry } from './ownerShell.ts';
import { createPlatform } from './platform.ts';

const MARK = '__MINION_SHELL__';
const said = (variables: Record<string, string>) => `welcome!\n${MARK}${Object.entries(variables).map(([name, value]) => `${name}=${value}${MARK}`).join('')}\nbye`;
const SECRET = 'http://me:hunter2@proxy.example';

describe('variablesIn', () => {
  it('takes only the names of the list, whatever the shell prints around them', () => {
    const found = variablesIn(said({ PATH: '/usr/bin:/opt/bin', JAVA_HOME: '/java\nhome', GOPATH: '', GITHUB_TOKEN: 'x', SSH_AUTH_SOCK: '/agent', HOME: '/else' }));
    expect(Object.fromEntries(found!)).toEqual({ PATH: '/usr/bin:/opt/bin', JAVA_HOME: '/java\nhome' });
  });

  it.each(['', 'no marks', said({}), said({ PATH: '' }), said({ JAVA_HOME: '/java' })])('is null for %j', output => {
    expect(variablesIn(output)).toBeNull();
  });
});

describe('createOwnerShell', () => {
  const setup = (stdout: () => string) => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin', HOME: '/Users/me' };
    const clock = { now: 0 };
    const ask = vi.fn(async () => ({ stdout: stdout(), code: 1, timedOut: true }));
    const lines: string[] = [];
    const log: Log = (...line) => void lines.push(JSON.stringify(line));
    const shell = createOwnerShell({ env, ask, now: () => clock.now });
    return { env, clock, ask, lines, log, shell };
  };

  it('puts the variables into the environment and no value into the log', async () => {
    const { env, lines, log, shell } = setup(() => said({ PATH: '/new', HTTPS_PROXY: SECRET, GITHUB_TOKEN: 'x' }));
    await shell.follow({ log, isNow: true });
    expect(env).toEqual({ PATH: '/new:/usr/bin', HTTPS_PROXY: SECRET, HOME: '/Users/me' });
    expect(lines).toEqual([]);
  });

  it('says in the log that the shell gave nothing, and not what it printed', async () => {
    const { env, lines, log, shell } = setup(() => `error near ${SECRET}`);
    await shell.follow({ log, isNow: true });
    expect(env.PATH).toBe('/usr/bin');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"warn"');
    expect(lines[0]).not.toContain('hunter2');
  });

  it('asks again at most once a minute, and has something new only when the shell has', async () => {
    let path_ = '/usr/bin';
    const { env, clock, ask, log, shell } = setup(() => said({ PATH: path_ }));
    const used = { PATH: '/usr/bin', CI: 'true' };
    const fresh = () => ({ PATH: env.PATH!, HOME: '/Users/me' });
    expect(await shell.newer(used, fresh)).toBeNull();
    expect(ask).not.toHaveBeenCalled();

    await shell.follow({ log, isNow: false });
    expect(await Promise.all([shell.newer(used, fresh), shell.newer(used, fresh)])).toEqual([null, null]);
    path_ = '/usr/bin:/pnpm';
    clock.now = 59_000;
    expect(await shell.newer(used, fresh)).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);

    clock.now = 60_000;
    expect(await shell.newer(used, fresh)).toEqual({ PATH: '/usr/bin:/pnpm', CI: 'true' });
    // Started before that, by another task.
    expect(await shell.newer(used, fresh)).toEqual({ PATH: '/usr/bin:/pnpm', CI: 'true' });
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

describe('withSecondTry', () => {
  const program = (exit: Exit | Promise<Exit>, output: string) => {
    const managed = { ref: null, stdin: { write: vi.fn(), end: vi.fn() }, onStdout: (take: (chunk: Uint8Array) => void) => take(Buffer.from(output)), onStderr: () => {}, exit: Promise.resolve(exit), kill: vi.fn(async () => {}) };
    return managed satisfies Managed;
  };
  const ended = (code: number): Exit => ({ code, signal: null });

  it('runs once more, and only once, as if it were the same program', async () => {
    const second = program(ended(127), 'two');
    const again = vi.fn(async () => second);
    const both = withSecondTry(program(ended(127), 'one '), again);
    let output = '';
    both.onStdout(chunk => (output += Buffer.from(chunk).toString()));
    both.stdin.end();
    expect(await both.exit).toEqual(ended(127));
    expect(output).toBe('one two');
    expect(again).toHaveBeenCalledTimes(1);
    expect(second.stdin.end).toHaveBeenCalled();
    await both.kill();
    expect(second.kill).toHaveBeenCalled();
  });

  it.each([[0], [1], [126]])('leaves an end with %i alone', async code => {
    const again = vi.fn(async () => null);
    expect(await withSecondTry(program(ended(code), ''), again).exit).toEqual(ended(code));
    expect(again).not.toHaveBeenCalled();
  });

  it('starts nothing any more once it was stopped', async () => {
    const first = Promise.withResolvers<Exit>();
    const again = vi.fn(async () => null);
    const both = withSecondTry(program(first.promise, ''), again);
    await both.kill();
    first.resolve(ended(127));
    expect(await both.exit).toEqual(ended(127));
    expect(again).not.toHaveBeenCalled();
  });
});

// Windows has no such shell, and there nobody asks one.
describe.skipIf(process.platform === 'win32')('a real shell', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'orc-shell-'));
  const before = { ...process.env };
  afterAll(() => {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
    rmSync(folder, { recursive: true, force: true });
  });
  const executable = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n${text}\n`);
    chmodSync(file, 0o755);
  };

  it('says the variables of the list, and nothing of the others', async () => {
    const platform = createPlatform({ dataDir: folder });
    const env = { PATH: '/usr/bin:/bin', JAVA_HOME: "/it's a \"java\"", GITHUB_TOKEN: SECRET };
    const { stdout } = await platform.exec('/bin/sh', ['-c', ASK_COMMAND], { cwd: folder, env, timeoutMs: 10_000 });
    expect(stdout).not.toContain('hunter2');
    expect(Object.fromEntries(variablesIn(stdout)!)).toEqual({ PATH: env.PATH, JAVA_HOME: env.JAVA_HOME });
  });

  it('finds a program that was installed while this runs, for a setup and a gate', async () => {
    const bin = path.join(folder, 'bin');
    // The owner's shell, whose startup files know the new folder.
    executable(path.join(folder, 'shell'), `export PATH="$PATH:${bin}"\neval "$2"`);
    process.env.SHELL = path.join(folder, 'shell');
    const platform = createPlatform({ dataDir: folder });
    await platform.followShell({ log: () => {}, isNow: false });
    executable(path.join(bin, 'orc-new-program'), 'echo found');
    const run = async (kind: 'setup' | 'gate' | null) => {
      const managed = platform.shell('orc-new-program', { cwd: folder, env: platform.minimalEnv({ CI: 'true' }), owner: kind && { kind } });
      let output = '';
      managed.onStdout(chunk => (output += Buffer.from(chunk).toString()));
      return [(await managed.exit).code, output.trim()];
    };
    expect(await run(null)).toEqual([127, '']);
    expect(await run('setup')).toEqual([0, 'found']);
    expect(await run('gate')).toEqual([0, 'found']);
  });
});
