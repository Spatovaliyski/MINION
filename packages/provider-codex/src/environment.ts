import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { agentTempName, type ProviderAccount, type ProviderDeps } from '@orc/contracts';

const TEMP_NAMES = new Set(['TEMP', 'TMP', 'TMPDIR']);
const isTemp = (name: string) => TEMP_NAMES.has(name.toUpperCase());

/**
 * Codex looks for PowerShell in PATH and takes the one from the Microsoft Store if it finds it.
 * That one can't start inside the sandbox ("CreateProcessAsUserW failed: 5"), so every command
 * of a write turn would fail.
 */
const withoutStoreApps = (path: string): string =>
  path
    .split(';')
    .filter(folder => !/[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(folder))
    .join(';');

/**
 * Codex makes the temporary folder writable for sandboxed commands. On Windows it does that by
 * changing the rights of every file in it, which took over a minute in a well-used one. So each
 * account has its own, emptied at every start.
 */
export const serverEnv = async ({ platform, scratchDir }: ProviderDeps, account: ProviderAccount): Promise<Record<string, string>> => {
  const temp = join(scratchDir, agentTempName(account));
  await rm(temp, { recursive: true, force: true }).catch(() => {});
  await mkdir(temp, { recursive: true });
  const env = platform.minimalEnv({ CODEX_HOME: account.homeDir });
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name, isTemp(name) ? temp : name.toUpperCase() === 'PATH' ? withoutStoreApps(value) : value]),
  );
};

/** What the commands of one turn need on top. The process is shared, so it can only reach them through the thread. */
export const commandEnv = (turn: Record<string, string>, server: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(turn).filter(([name, value]) => server[name] !== value && !isTemp(name)));
