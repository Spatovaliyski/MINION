import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommandResult } from '@orc/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPlatform } from './platform.ts';
import { createProgramFinder, listPlaces } from './programs.ts';

const NATIVE = '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
let home: string;
let started: string[];
let outputs: Record<string, string>;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'orc-find čš 猫-'));
  started = [];
  outputs = {};
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const file = (relative: string, content = 'x') => {
  const full = path.join(home, relative);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
};
const finder = (pathFolders: string[] = []) =>
  createProgramFinder({
    system: 'windows',
    home,
    programsDir: path.join(home, 'own'),
    env: { Path: pathFolders.map(folder => path.join(home, folder)).join(';'), LOCALAPPDATA: path.join(home, 'Local'), APPDATA: path.join(home, 'Roaming'), ProgramFiles: path.join(home, 'Program Files') },
    run: async (exe): Promise<CommandResult> => {
      started.push(exe);
      const stdout = outputs[exe] ?? (exe.endsWith('git.exe') ? 'git version 2.55.0.windows.1\n' : exe.endsWith('codex.exe') ? 'codex-cli 0.162.1\n' : exe.endsWith('tailscale.exe') ? '1.92.3\r\n  tailscale commit: 0123abc\r\n  go version: go1.25.5\r\n' : '2.1.358 (Claude Code)\n');
      return { code: stdout === '' ? 1 : 0, signal: null, stdout, stderr: '', timedOut: false, truncated: false };
    },
  });

describe.runIf(process.platform === 'win32' && process.arch === 'x64')('findProgram on Windows', () => {
  describe('claude', () => {
    const app = (version: string, hash = 'abc') => file(`Local/Claude-Data/claude_x/claude-code/${version}/${hash}/claude.exe`);

    it('prefers the official installer, then PATH, then the newest copy of the Claude app', async () => {
      app('2.1.99');
      app('2.0.400');
      const newest = app('2.1.358');
      app('not-a-version');
      expect(await finder(['bin'])('claude')).toEqual({ path: newest, version: '2.1.358', source: 'app' });

      const onPath = file('bin/claude.exe');
      expect(await finder(['bin'])('claude')).toMatchObject({ path: onPath, source: 'system' });

      const official = file('.local/bin/claude.exe');
      expect(await finder(['bin'])('claude')).toMatchObject({ path: official, source: 'system' });
    });

    it('looks again every time, so an updated app copy is found', async () => {
      const find = finder();
      app('2.1.358');
      await find('claude');
      const updated = app('2.1.360');
      expect((await find('claude'))?.path).toBe(updated);
    });

    it('goes on to the next copy when one does not run', async () => {
      const working = app('2.1.358');
      outputs[app('2.1.400')] = '';
      expect((await finder()('claude'))?.path).toBe(working);
    });

    it('prefers the newest copy that this app installed, as long as it runs', async () => {
      const official = file('.local/bin/claude.exe');
      const older = file('own/claude/2.1.9/claude.exe');
      const newer = file('own/claude/2.1.10/claude.exe');
      file('own/.incoming-1/files/claude.exe');
      expect(await finder()('claude')).toMatchObject({ path: newer, source: 'own' });
      outputs[newer] = '';
      expect(await finder()('claude')).toMatchObject({ path: older, source: 'own' });
      outputs[older] = '';
      expect(await finder()('claude')).toMatchObject({ path: official, source: 'system' });
    });

    it('uses only the chosen path when there is one', async () => {
      app('2.1.358');
      const chosen = file('my tools/claude.exe');
      expect(await finder()('claude', chosen)).toEqual({ path: chosen, version: '2.1.358', source: 'setting' });
      expect(await finder()('claude', path.join(home, 'gone.exe'))).toBeNull();
      expect(await finder()('claude', 'claude.exe')).toBeNull();
    });

    it('finds the program behind the npm command', async () => {
      const exe = file('npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe');
      file('npm/claude.cmd', '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
      expect((await finder(['npm'])('claude'))?.path).toBe(exe);
    });
  });

  describe('codex', () => {
    const shim = '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
    const install = () => {
      file('npm/node_modules/@openai/codex/bin/codex.js');
      file('npm/node_modules/@openai/codex/package.json', '{"name":"@openai/codex"}');
      file('npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/package.json', '{"name":"@openai/codex-win32-x64"}');
      return { cmd: file('npm/codex.cmd', shim), exe: file(`npm/node_modules/@openai/codex/node_modules/${NATIVE}`) };
    };

    it('finds the native program behind the npm command, also when that was chosen', async () => {
      const { cmd, exe } = install();
      expect(await finder(['npm'])('codex')).toEqual({ path: exe, version: '0.162.1', source: 'system' });
      expect(await finder()('codex', cmd)).toMatchObject({ path: exe, source: 'setting' });
    });

    it('returns nothing rather than a command that can not be started', async () => {
      const { exe } = install();
      rmSync(exe);
      expect(await finder(['npm'])('codex')).toBeNull();
      expect(started).toEqual([]);
    });
  });

  it('finds Tailscale where its installer puts it, and on PATH before that', async () => {
    expect(await finder(['bin'])('tailscale')).toBeNull();
    const installed = file('Program Files/Tailscale/tailscale.exe');
    expect(await finder(['bin'])('tailscale')).toEqual({ path: installed, version: '1.92.3', source: 'system' });
    const onPath = file('bin/tailscale.exe');
    expect((await finder(['bin'])('tailscale'))?.path).toBe(onPath);
    expect(await finder()('tailscale', installed)).toMatchObject({ path: installed, source: 'setting' });
  });

  it('does not lose the answer when its temporary folder can not be removed yet', async () => {
    const git = file('bin/git.exe');
    let holder: ReturnType<typeof spawn> | undefined;
    let left = '';
    const find = createProgramFinder({
      system: 'windows',
      home,
      env: { Path: path.dirname(git) },
      run: async (_exe, _args, { cwd }) => {
        left = cwd;
        // On Windows a folder can't go while it is the current one of a process.
        holder = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 20_000)'], { cwd });
        await new Promise(resolve => holder!.stdout!.once('data', resolve));
        return { code: 0, signal: null, stdout: 'git version 2.55.0\n', stderr: '', timedOut: false, truncated: false };
      },
    });
    try {
      expect(await find('git')).toMatchObject({ version: '2.55.0' });
    } finally {
      await new Promise(resolve => (holder!.once('close', resolve), holder!.kill()));
      rmSync(left, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('starts Git itself instead of the launcher of Git for Windows', async () => {
    const launcher = file('Program Files/Git/cmd/git.exe');
    expect((await finder()('git'))?.path).toBe(launcher);
    const older = file('Program Files/Git/mingw64/bin/git.exe');
    expect((await finder()('git'))?.path).toBe(older);
    const git = file('Program Files/Git/ucrt64/bin/git.exe');
    expect((await finder()('git'))?.path).toBe(git);
    expect((await finder(['Program Files/Git/cmd', 'Program Files/Git/bin'])('git'))?.path).toBe(git);
    expect(await finder()('git', launcher)).toMatchObject({ path: git, source: 'setting' });
    // Another tool's folder that only has the same name.
    const other = file('tools/git.exe');
    expect((await finder(['tools'])('git'))?.path).toBe(other);
  });

  it('uses the Git that this app installed only where there is no other one', async () => {
    const own = file('own/git/2.56.1/ucrt64/bin/git.exe');
    expect(await finder()('git')).toMatchObject({ path: own, source: 'own' });
    const other = file('tools/git.exe');
    expect(await finder(['tools'])('git')).toMatchObject({ path: other, source: 'system' });
  });

  it('never looks in relative PATH folders', async () => {
    const find = createProgramFinder({ system: 'windows', home, env: { PATH: '.;;bin' }, run: async () => Promise.reject(new Error('started')) });
    expect(await find('git')).toBeNull();
  });

  it.each([
    ['git version 2.50.1 (Apple Git-155)\n', '2.50.1'],
    ['git version 2.39.5 (Apple Git-154)\n', '2.39.5'],
    ['git version 2.55.0.windows.3\r\n', '2.55.0'],
    ['git version 2.50.1\n', '2.50.1'],
  ])('reads the version of Git from %j', async (stdout, version) => {
    outputs[file('bin/git.exe')] = stdout;
    expect((await finder(['bin'])('git'))?.version).toBe(version);
  });

  it('asks a program for its version once, until its file changes', async () => {
    const git = file('bin/git.exe');
    const find = finder(['bin']);
    expect((await find('git'))?.version).toBe('2.55.0');
    await find('git');
    expect(started).toHaveLength(1);
    writeFileSync(git, 'longer');
    await find('git');
    expect(started).toHaveLength(2);
  });
});

it('looks for Tailscale on a Mac as a command and inside its app', () => {
  const places = listPlaces('tailscale', {}, 'macos', '/Users/me');
  expect(places).toEqual(['/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']);
});

it('finds the real Git on this computer', async () => {
  const git = await createPlatform().findProgram('git');
  expect(git).toMatchObject({ source: 'system', version: expect.stringMatching(/^\d+\.\d+/) });
  expect(path.isAbsolute(git!.path)).toBe(true);
}, 30_000);
