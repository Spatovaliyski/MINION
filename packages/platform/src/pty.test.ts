import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProcessChange, ProcRef, Pty } from '@orc/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlatform } from './platform.ts';
import { findShell, shellEnv } from './pty.ts';
import { createWindowsHelper } from './windowsHelper.ts';
import { isRunning, waitUntil } from './testing/tree.ts';

vi.setConfig({ testTimeout: 60_000 });

describe('the shell', () => {
  const windows = (env: NodeJS.ProcessEnv, ...files: string[]) => findShell({ system: 'windows', env, systemRoot: 'C:\\Windows', exists: file => files.includes(file) });
  const mac = (shell: string | undefined, ...files: string[]) => findShell({ system: 'macos', env: { SHELL: shell }, systemRoot: '', exists: file => files.includes(file) });

  it('is the newer PowerShell where there is one', () => {
    const alias = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
    const installed = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    const env = { Path: 'C:\\Windows;C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps', ProgramFiles: 'C:\\Program Files' };
    expect(windows(env, alias, installed)).toEqual({ name: 'PowerShell', exe: alias, args: ['-NoLogo'] });
    expect(windows(env, installed).exe).toBe(installed);
    expect(windows(env)).toMatchObject({ name: 'Windows PowerShell', exe: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' });
  });

  it("is the owner's own on a Mac, as a login shell", () => {
    expect(mac('/opt/homebrew/bin/fish', '/opt/homebrew/bin/fish', '/bin/zsh')).toEqual({ name: 'fish', exe: '/opt/homebrew/bin/fish', args: ['-l'] });
    for (const gone of ['/gone/fish', 'zsh', undefined]) expect(mac(gone, 'zsh', '/bin/zsh').exe).toBe('/bin/zsh');
    expect(mac(undefined).exe).toBe('/bin/bash');
  });

  it('gets the environment of an ordinary terminal, without what is ours or of another one', () => {
    const base = { Path: 'C:\\bin', MY_TOKEN: 'mine', MINION_X: '1', ORC_DATA_DIR: 'x', WT_SESSION: 'w', TERM_PROGRAM: 'vscode', PSModulePath: 'other', LANG: 'de_AT.UTF-8' };
    const common = { Path: 'C:\\bin', MY_TOKEN: 'mine', TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'de_AT.UTF-8' };
    expect(shellEnv('windows', base)).toEqual(common);
    expect(shellEnv('macos', base)).toEqual({ ...common, PSModulePath: 'other' });
    expect(shellEnv('macos', {}).LANG).toBe('en_US.UTF-8');
  });
});

describe('a shell on a screen', () => {
  const platform = createPlatform();
  const windows = process.platform === 'win32';
  let folder: string;
  const open: Pty[] = [];

  beforeAll(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'orc shell čšž-'));
  });
  afterEach(async () => {
    await Promise.all(open.splice(0).map(pty => pty.kill().catch(() => {})));
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const start = async (cwd = folder) => {
    const screen = { text: '' };
    const pty: Pty = await platform.openShell({
      cwd,
      columns: 90,
      rows: 20,
      onData: text => {
        screen.text += text;
        // Otherwise the console waits three seconds for the page to say what it can show.
        if (text.includes('\x1b[c')) queueMicrotask(() => pty.write('\x1b[?1;2c'));
      },
    });
    open.push(pty);
    const shows = async (pattern: RegExp) => {
      await waitUntil(() => pattern.test(screen.text), 30_000);
      expect(screen.text).toMatch(pattern);
    };
    return { pty, screen, shows };
  };
  const node = windows ? `& "${process.execPath}"` : `"${process.execPath}"`;
  // Put together there, so that the echo of the line doesn't look like its output.
  const say = (code: string) => `${node} -p "'<' + (${code}) + '>'"\r`;

  it('takes text and sizes, interrupts, and reports its exit code', async () => {
    const changes: ProcessChange[] = [];
    const unsubscribe = platform.onProcess(change => changes.push(change));
    const { pty, shows } = await start();
    pty.write(say("process.cwd().slice(-3) + 'Жук猫😀' + process.stdout.columns + process.env.TERM"));
    await shows(/<.{3}Жук猫😀90xterm-256color>/u);
    pty.resize(101, 30);
    pty.write(say('[process.stdout.columns, process.stdout.rows]'));
    await shows(/<101,30>/);

    pty.write(`${node} -e "console.log('wait' + 'ing'); setTimeout(() => {}, 60000)"\r`);
    await shows(/waiting/);
    pty.write('\x03');
    // The console throws away what was typed before the interrupt arrived.
    const again = setInterval(() => pty.write(say("'go' + 'ne'")), 1_000);
    await shows(/<gone>/).finally(() => clearInterval(again));

    pty.write('exit 7\r');
    expect(await pty.exit).toBe(7);
    unsubscribe();
    const { ref, owner } = changes[0] as Extract<ProcessChange, { change: 'started' }>;
    expect(changes).toEqual([{ change: 'started', ref, owner }, { change: 'exited', ref }]);
    // Nothing of this may throw after the end.
    pty.write('late');
    pty.resize(80, 20);
    pty.pause();
    await pty.kill();
  });

  const SLEEPER = 'setTimeout(() => {}, 60_000)';
  /** The child doesn't belong to the console, so closing that alone would leave it. */
  const PROGRAM = `const child = require('child_process').spawn(process.execPath, ['-e', '${SLEEPER}'], { stdio: 'ignore', detached: true, windowsHide: true }); console.log('<' + [process.pid, child.pid] + '>'); ${SLEEPER}`;
  const pidsIn = (text: string) => /<(\d+),(\d+)>/.exec(text)!.slice(1).map(Number);

  it('ends with everything that was started in it, and leaves the folder free', async () => {
    const inside = path.join(folder, 'inside');
    mkdirSync(inside);
    const { pty, screen, shows } = await start(inside);
    pty.write(`${node} -e "${PROGRAM}"\r`);
    await shows(/<\d+,\d+>/);
    const pids = pidsIn(screen.text);
    expect(pids.map(isRunning)).toEqual([true, true]);
    // What a page that reads slowly leaves behind.
    pty.pause();
    await Promise.all([pty.kill(), pty.kill()]);
    expect(pids.map(isRunning)).toEqual([false, false]);
    await platform.removeDir(inside, folder);
    if (!windows) return;
    const helper = createWindowsHelper(process.env.SystemRoot!);
    // The console is a child of this process, and has to go with its shell. The only ones left are helpers that list processes.
    const ours = async () => (await helper.snapshot()).filter(({ ppid }) => ppid === process.pid).length;
    await vi.waitFor(async () => expect(await ours()).toBe(2), { timeout: 10_000, interval: 200 });
  });

  it('leaves nothing after a crash of the daemon', async () => {
    const daemon = spawn(process.execPath, [path.join(import.meta.dirname, 'testing/shellDaemon.ts'), folder, `${node} -e "${PROGRAM}"\r`], { stdio: ['ignore', 'pipe', 'inherit'] });
    const ended = new Promise(resolve => daemon.once('exit', resolve));
    let printed = '';
    daemon.stdout.on('data', chunk => (printed += chunk));
    await waitUntil(() => printed.includes('\n'), 30_000);
    daemon.kill('SIGKILL');
    await ended;
    const { ref, screen } = JSON.parse(printed) as { ref: ProcRef; screen: string };
    const pids = pidsIn(screen);
    // The detached one is beyond the reach of the system's own cleaning up.
    expect(isRunning(pids[1]!)).toBe(true);
    await createPlatform().reap([ref]);
    expect([ref.pid, ...pids].map(isRunning)).toEqual([false, false, false]);
  });

  it('says what is wrong, without starting anything', async () => {
    await expect(start(path.join(folder, 'nowhere'))).rejects.toMatchObject({ code: 'unavailable' });
  });
});
