import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CheckCommand, Danger } from '@orc/contracts';
import { testPlatform } from '../testing/bench.ts';
import { createDangerCheck } from './danger.ts';

/* The check looks at real folders here, but it only gets texts. Nothing may be added that runs one. */

let dir: string;
let check: CheckCommand;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'orc-danger-')));
  for (const folder of ['home/projects/shop', 'home/.ssh', 'data/worktrees/one/src', 'data/worktrees/two', 'data/scratch/t-a']) mkdirSync(path.join(dir, folder), { recursive: true });
  writeFileSync(path.join(dir, 'home/projects/shop/a.txt'), 'x');
  const dataDir = path.join(dir, 'data');
  check = createDangerCheck({ platform: testPlatform(dataDir), dataDir }, path.join(dir, 'home'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const root = () => path.join(dir, 'data', 'worktrees', 'one');
const slashes = (place: string) => path.join(dir, place).replaceAll('\\', '/');
const found = (command: string): Danger | null =>
  check({ shell: 'bash', command, cwd: root(), root: root(), tempDir: path.join(dir, 'data', 'scratch', 't-a'), accountDir: path.join(dir, 'data', 'accounts', 'a'), isDirect: false });

it('knows the folders of this computer', () => {
  expect(found('rm -rf src')).toBeNull();
  expect(found(`rm -rf "${slashes('data/scratch/t-a')}/x"`)).toBeNull();
  expect(found(`rm -rf "${slashes('home/projects/shop')}"`)).toEqual({ isCertain: true, why: 'outside', target: expect.stringMatching(/home\/projects\/shop$/) });
  expect(found('rm -rf ~/.ssh')).toMatchObject({ isCertain: true, why: 'system' });
  expect(found(`rm -rf "${slashes('data')}"`)).toMatchObject({ isCertain: true, why: 'system' });
  expect(found('rm -rf ../two')).toMatchObject({ isCertain: true, why: 'system' });
  expect(found('rm -rf ../one')).toMatchObject({ isCertain: true, why: 'own_folder' });
});

it('follows links on the disk', () => {
  symlinkSync(path.join(dir, 'home', 'projects'), path.join(root(), 'link'), 'junction');
  expect(found('rm -rf link/shop')).toMatchObject({ isCertain: true, why: 'outside', target: expect.stringMatching(/home\/projects\/shop$/) });
  expect(found('echo x > link/shop/a.txt')).toMatchObject({ isCertain: true, why: 'outside' });
  // Not there yet, so nothing would be lost.
  expect(found('echo x > link/shop/new.txt')).toBeNull();
  expect(found('rm -rf link/gone/deeper')).toMatchObject({ isCertain: true, why: 'outside' });
});

it.runIf(path.sep === '\\')('knows the temporary folder of the owner', () => {
  const temp = path.join(dir, 'home', 'AppData', 'Local', 'Temp');
  mkdirSync(path.join(temp, 'a long name'), { recursive: true });
  symlinkSync(path.join(dir, 'home', 'projects'), path.join(temp, 'link'), 'junction');
  const dataDir = path.join(dir, 'data');
  check = createDangerCheck({ platform: testPlatform(dataDir), dataDir }, path.join(dir, 'home'), temp);
  const inTemp = slashes('home/AppData/Local/Temp');
  expect(found(`rm -rf "${inTemp}/a long name"`)).toBeNull();
  expect(found(`rm -rf '\\\\?\\${temp}\\gone'`)).toBeNull();
  // Without short names on this drive there is no such folder, and it is free as well.
  expect(found(`rm -rf "${inTemp}/ALONGN~1/x"`)).toBeNull();
  expect(found(`cp a.txt "${inTemp}/"`)).toBeNull();
  expect(found(`rm -rf "${inTemp}"`)).toMatchObject({ isCertain: true, why: 'outside' });
  expect(found(`rm -rf "${inTemp}/link/shop"`)).toMatchObject({ isCertain: true, why: 'outside', target: expect.stringMatching(/home\/projects\/shop$/) });
  // One that holds the home folder, as the real one does in this test.
  check = createDangerCheck({ platform: testPlatform(dataDir), dataDir }, path.join(dir, 'home'), dir);
  expect(found(`rm -rf "${inTemp}/x"`)).toMatchObject({ isCertain: true, why: 'outside' });
});
