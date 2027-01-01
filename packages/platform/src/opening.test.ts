import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOpener, ownerEnv, type Start } from './opening.ts';
import { waitUntil } from './testing/tree.ts';

const ODD = 'a b, "c" & calc; $(id) %PATH% `x` \'d\'';
const LOCAL = 'C:\\Users\\me\\AppData\\Local';
const TERMINAL = `${LOCAL}\\Microsoft\\WindowsApps\\wt.exe`;
const VSCODE = `${LOCAL}\\Programs\\Microsoft VS Code\\Code.exe`;

/** What would be started where only these files are there. Nothing is. */
const opener = (system: 'windows' | 'macos', files: string[], env: NodeJS.ProcessEnv = { LOCALAPPDATA: LOCAL, ProgramFiles: 'C:\\Program Files' }) => {
  const started: (Start & { env: Record<string, string> })[] = [];
  const { findEditors, openFolder } = createOpener({
    system,
    env,
    systemRoot: 'C:\\Windows',
    home: '/Users/me',
    exists: file => files.includes(file),
    start: async (start, env) => void started.push({ ...start, env }),
  });
  return { findEditors, started, open: async (...[folder, entry]: Parameters<typeof openFolder>) => (await openFolder(folder, entry), started.at(-1)!) };
};

describe('on Windows', () => {
  // Windows allows no quotes in a name, and everything else.
  const folder = `C:\\work\\${ODD.replaceAll('"', '')}`;

  it('gives Explorer and the terminals a fixed command, whatever the folder is called', async () => {
    const { open } = opener('windows', [TERMINAL]);
    expect(await open(folder, 'files')).toMatchObject({ exe: 'C:\\Windows\\explorer.exe', args: ['.'], cwd: folder });
    expect(await open(folder, 'terminal')).toMatchObject({ exe: TERMINAL, args: ['-d', '.'], cwd: folder });
    expect(await opener('windows', []).open(folder, 'terminal')).toMatchObject({
      exe: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/c', 'start', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
      cwd: folder,
    });
  });

  it('gives an editor the folder as one argument, and does not start it in there', async () => {
    expect(await opener('windows', [VSCODE]).open(folder, 'vscode')).toMatchObject({ exe: VSCODE, args: [folder], cwd: path.win32.dirname(VSCODE) });
  });

  it('finds editors where their installers put them, and by their command elsewhere', () => {
    expect(opener('windows', []).findEditors()).toEqual([]);
    expect(opener('windows', [VSCODE, 'C:\\Program Files\\Zed\\Zed.exe']).findEditors()).toEqual(['vscode', 'zed']);
    const files = ['D:\\Code\\bin\\code.cmd', 'D:\\Code\\Code.exe', 'D:\\Cu\\resources\\app\\bin\\cursor.cmd', 'D:\\Cu\\Cursor.exe'];
    // A relative folder would be whatever lies in the current one.
    expect(opener('windows', files, { Path: 'bin;D:\\Code\\bin;D:\\Cu\\resources\\app\\bin' }).findEditors()).toEqual(['vscode', 'cursor']);
  });
});

describe('on a Mac', () => {
  const folder = `/Users/me/${ODD}`;

  it('hands the folder to each app as one argument', async () => {
    const app = '/Applications/Visual Studio Code.app';
    const { open, findEditors } = opener('macos', [app, '/Users/me/Applications/Zed.app']);
    expect(findEditors()).toEqual(['vscode', 'zed']);
    expect(await open(folder, 'files')).toMatchObject({ exe: '/usr/bin/open', args: ['-a', 'Finder', folder], cwd: '/' });
    expect(await open(folder, 'terminal')).toMatchObject({ exe: '/usr/bin/open', args: ['-a', 'Terminal', folder] });
    expect(await open(folder, 'vscode')).toMatchObject({ exe: '/usr/bin/open', args: ['-a', app, folder] });
  });

  it('only shows a folder that is named like an app, which would be started', async () => {
    expect((await opener('macos', []).open('/Users/me/Evil.app', 'files')).args).toEqual(['-R', '/Users/me/Evil.app']);
  });
});

it.each(['windows', 'macos'] as const)('starts nothing for an editor that is not there or a path that is not whole, on %s', async system => {
  const { open, started } = opener(system, []);
  await expect(open(system === 'windows' ? 'C:\\work' : '/work', 'cursor')).rejects.toMatchObject({ code: 'unavailable' });
  for (const folder of ['work', '-a', '']) await expect(open(folder, 'files')).rejects.toMatchObject({ code: 'invalid' });
  expect(started).toEqual([]);
});

it("gives a program the owner's own environment, and nothing of this app", async () => {
  const own = { Path: 'C:\\bin', EDITOR: 'vim', AWS_PROFILE: 'mine', LOCALAPPDATA: LOCAL };
  const ours = { ORC_SECRET_FOR_TEST: 'x', ORC_DATA_DIR: 'x', orc_token: 'x', MINION_PROCESS: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_CHANNEL_FD: '3', npm_config_token: 'x', INIT_CWD: 'x' };
  expect(ownerEnv({ ...own, ...ours })).toEqual(own);
  expect((await opener('windows', [], { ...own, ...ours }).open('C:\\work', 'files')).env).toEqual(own);
});

it('leaves what it started running when this app has ended', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'orc opening-'));
  try {
    const late = path.join(folder, 'late.txt');
    // Ends itself after a moment, long after the program that started it.
    const program = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(late)}, 'done'), 700)`;
    const { status } = spawnSync(process.execPath, [path.join(import.meta.dirname, 'testing/opener.ts'), program], { cwd: os.tmpdir(), encoding: 'utf8' });
    expect([status, existsSync(late)]).toEqual([0, false]);
    await waitUntil(() => existsSync(late) && readFileSync(late, 'utf8') === 'done', 20_000);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
