import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { ProgramInfo } from '@orc/contracts';

const windows = process.platform === 'win32';
const TARGETS: Record<string, [string, string]> = {
  'win32-x64': ['@openai/codex-win32-x64', 'x86_64-pc-windows-msvc'],
  'win32-arm64': ['@openai/codex-win32-arm64', 'aarch64-pc-windows-msvc'],
  'darwin-x64': ['@openai/codex-darwin-x64', 'x86_64-apple-darwin'],
  'darwin-arm64': ['@openai/codex-darwin-arm64', 'aarch64-apple-darwin'],
};

const inPackage = (root: string): string | null => {
  const target = TARGETS[`${process.platform}-${process.arch}`];
  if (!target) return null;
  try {
    const manifest = createRequire(join(realpathSync(root), 'package.json')).resolve(`${target[0]}/package.json`);
    const exe = join(dirname(manifest), 'vendor', target[1], 'bin', windows ? 'codex.exe' : 'codex');
    return existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
};

const onPath = (): string | null => {
  for (const folder of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    if (windows && existsSync(join(folder, 'codex.exe'))) return join(folder, 'codex.exe');
    if (windows && existsSync(join(folder, 'codex.cmd'))) return inPackage(join(folder, 'node_modules', '@openai', 'codex'));
    if (!windows && existsSync(join(folder, 'codex'))) {
      const file = realpathSync(join(folder, 'codex'));
      return file.endsWith('.js') ? inPackage(dirname(dirname(file))) : file;
    }
  }
  return null;
};

/**
 * The real program, or null. Unlike `Platform.findProgram` it never runs Codex without a
 * temporary CODEX_HOME, so the tests can't touch ~/.codex. ORC_TEST_CODEX picks another copy.
 */
export const installedCodex = (): ProgramInfo | null => {
  const path = process.env.ORC_TEST_CODEX || onPath();
  if (!path) return null;
  const home = mkdtempSync(join(tmpdir(), 'orc-codex-version-'));
  try {
    const { stdout } = spawnSync(path, ['--version'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', timeout: 20_000, windowsHide: true });
    const version = /\d+\.\d+\.\d+/.exec(stdout ?? '')?.[0];
    return version ? { path, version, source: 'setting' } : null;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};
