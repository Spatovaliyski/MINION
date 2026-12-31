import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openUrlCommand, terminalScript, windowsTerminalCommand } from './desktop.ts';
import { parsePs } from './processTable.ts';
import { MARKER_VARIABLE } from './processTree.ts';
import { parseVmStat } from './resources.ts';

/** The formats come from the macOS manual pages. Nobody has compared them with a real Mac yet. */
describe('parsePs', () => {
  it('reads processes, their start in UTC and their marker', () => {
    const output = [
      '    1     0     1  12345 Ss   Tue Dec 29 08:00:01 2026     /sbin/launchd',
      `  812     1   812   2048 S+   Sat Jan  2 14:05:09 2027     node server.js HOME=/Users/me ${MARKER_VARIABLE}=0a1b-2c PATH=/bin`,
      '  813   812   812      0 Z    Sat Jan  2 14:05:10 2027     (sh)',
      'something else',
    ].join('\n');
    expect(parsePs(output)).toEqual([
      { pid: 1, ppid: 0, group: 1, startedMs: Date.UTC(2026, 11, 29, 8, 0, 1), exactStart: expect.any(String), memory: 12345 * 1024, marker: null },
      { pid: 812, ppid: 1, group: 812, startedMs: Date.UTC(2027, 0, 2, 14, 5, 9), exactStart: expect.any(String), memory: 2048 * 1024, marker: '0a1b-2c' },
    ]);
  });
});

describe('parseVmStat', () => {
  it('counts memory that can be handed out at once', () => {
    const output = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               1000.
Pages active:                           400000.
Pages inactive:                           2000.
Pages speculative:                         300.
Pages wired down:                       100000.
Pages purgeable:                            40.`;
    expect(parseVmStat(output)).toBe(3340 * 16384);
    expect(parseVmStat('nonsense')).toBeNull();
  });
});

describe('opening things', () => {
  it('opens web addresses only', () => {
    expect(openUrlCommand('http://127.0.0.1:4000/#code=a&b', 'windows', 'C:\\Windows').args.at(-1)).toBe('http://127.0.0.1:4000/#code=a&b');
    for (const url of ['file:///C:/Windows/notepad.exe', 'calculator:', 'C:\\x.exe', 'javascript:alert(1)', '']) {
      expect(() => openUrlCommand(url, 'windows', 'C:\\Windows')).toThrow('web addresses');
    }
  });

  it('refuses what cmd.exe can not quote', () => {
    for (const argument of ['a" & calc "', 'two\nlines']) {
      expect(() => windowsTerminalCommand('C:\\claude.exe', [argument], 'C:\\Windows')).toThrow('terminal');
    }
  });

  const sh = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';
  it.runIf(existsSync(sh))('writes a terminal script that sets folder and environment exactly, then removes itself', () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "orc it's a script-"));
    try {
      const cwd = path.join(folder, "the owner's $HOME");
      mkdirSync(cwd);
      const file = path.join(folder, 'run.command');
      const code = 'console.log(JSON.stringify([process.argv[1], process.cwd(), process.env.VALUE, process.env.ANTHROPIC_API_KEY]))';
      const env = { VALUE: "it's $(whoami) `x`", SystemRoot: process.env.SystemRoot ?? '' };
      writeFileSync(file, terminalScript(process.execPath, ['-e', code, "don't $PATH"], { cwd, env }));
      const { stdout } = spawnSync(sh, [file], { encoding: 'utf8', env: { ...process.env, ANTHROPIC_API_KEY: 'from the shell profile' } });
      expect(JSON.parse(stdout)).toEqual(["don't $PATH", cwd, env.VALUE, null]);
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
