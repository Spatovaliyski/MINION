import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_FOLDER } from '@orc/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPlatform } from './platform.ts';

const windows = process.platform === 'win32';
const platform = createPlatform();
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'orc folders čš-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const make = (...parts: string[]) => {
  const full = path.join(folder, ...parts);
  mkdirSync(full, { recursive: true });
  return full;
};

describe('removeDir', () => {
  it('removes a folder with read-only files and very long paths', async () => {
    const parent = make('trees');
    const deep = make('trees', 'one', ...Array.from({ length: 12 }, (_, i) => `${i}`.repeat(30)));
    writeFileSync(path.join(deep, 'object'), 'x', { mode: 0o444 });
    await platform.removeDir(path.join(parent, 'one'), parent);
    expect(existsSync(path.join(parent, 'one'))).toBe(false);
    expect(existsSync(parent)).toBe(true);
    await platform.removeDir(path.join(parent, 'one'), parent);
    await platform.removeDir(path.join(parent, 'never', 'there'), parent);
  });

  it('refuses everything outside the parent, and the parent itself', async () => {
    const parent = make('trees');
    const other = make('trees-of-someone-else');
    for (const target of [parent, folder, other, path.join(parent, '..', 'trees-of-someone-else'), 'relative']) {
      await expect(platform.removeDir(target, parent)).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(existsSync(other)).toBe(true);
  });

  it('does not follow links out of the parent', async () => {
    const parent = make('trees');
    const outside = make('outside', 'inner');
    writeFileSync(path.join(outside, 'keep'), 'x');
    make('trees', 'one');
    symlinkSync(path.join(folder, 'outside'), path.join(parent, 'one', 'link'), 'junction');
    symlinkSync(path.join(folder, 'outside'), path.join(parent, 'way-out'), 'junction');

    await expect(platform.removeDir(path.join(parent, 'way-out', 'inner'), parent)).rejects.toMatchObject({ code: 'invalid' });
    await platform.removeDir(path.join(parent, 'one'), parent);
    await platform.removeDir(path.join(parent, 'way-out'), parent);
    expect(existsSync(path.join(outside, 'keep'))).toBe(true);
    expect(existsSync(path.join(parent, 'way-out'))).toBe(false);
  });

  it('waits for a program that is still using the folder', async () => {
    const parent = make('trees');
    const busy = make('trees', 'busy');
    const child = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 1200)'], { cwd: busy });
    await new Promise(resolve => child.stdout.once('data', resolve));
    await platform.removeDir(busy, parent);
    expect(existsSync(busy)).toBe(false);
  });
});

describe('privateDir', () => {
  it('gives access to this user only, and can be repeated', async () => {
    const target = path.join(folder, 'accounts', 'one');
    await platform.privateDir(target);
    await platform.privateDir(target);
    writeFileSync(path.join(target, 'login'), 'x');
    if (!windows) {
      expect(statSync(target).mode & 0o777).toBe(0o700);
      return;
    }
    // SDDL, because the plain output is in the language of Windows. A: allow, SY: system, BA: administrators.
    const acl = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Acl -LiteralPath $env:ORC_TARGET).Sddl'], {
      env: { SystemRoot: process.env.SystemRoot, ORC_TARGET: target },
      encoding: 'utf8',
    });
    const entries = [...acl.matchAll(/\(A;[^)]*;([^;)]+)\)/g)].map(match => match[1]);
    expect(acl).toContain('D:P');
    expect(entries).toHaveLength(3);
    expect(entries).toEqual(expect.arrayContaining(['SY', 'BA']));
  });

  it.runIf(windows)('leaves the files inside alone when the folder is private already, and repairs one that is not', async () => {
    const target = make('data');
    const file = path.join(target, 'login');
    writeFileSync(file, 'x');
    // Windows changes this time with every write of the permissions, even of the same ones.
    const changed = () => statSync(file, { bigint: true }).ctimeNs;
    await platform.privateDir(target);
    const first = changed();
    await platform.privateDir(target);
    expect(changed()).toBe(first);

    execFileSync(path.join(process.env.SystemRoot!, 'System32', 'icacls.exe'), [target, '/remove:g', '*S-1-5-18']);
    const damaged = changed();
    await platform.privateDir(target);
    expect(changed()).toBeGreaterThan(damaged);
  });
});

describe('dataDir', () => {
  it('uses the given folder, then ORC_DATA_DIR, then the home folder', () => {
    const before = process.env.ORC_DATA_DIR;
    try {
      process.env.ORC_DATA_DIR = path.join(folder, 'env');
      expect(createPlatform({ dataDir: path.join(folder, 'option') }).dataDir()).toBe(path.join(folder, 'option'));
      expect(createPlatform().dataDir()).toBe(path.join(folder, 'env'));
      process.env.ORC_DATA_DIR = '';
      expect(createPlatform().dataDir()).toBe(path.join(os.homedir(), DATA_FOLDER));
    } finally {
      if (before === undefined) delete process.env.ORC_DATA_DIR;
      else process.env.ORC_DATA_DIR = before;
    }
  });
});
