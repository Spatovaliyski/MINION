import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { APP_NAME, MIN_PROGRAM_VERSION, OrcError, type Platform, type ProgramInfo } from '@orc/contracts';

/**
 * With the system keyring, two account folders could end up sharing one login. `file` is
 * Codex's default today, and written down so that a new default can't change it.
 */
const FIRST_CONFIG = `# Created by ${APP_NAME} for this account. Your own ~/.codex is not used.
cli_auth_credentials_store = "file"
`;

/** Has to happen before Codex first starts in the folder. Leaves an existing config.toml alone. */
export const prepareHome = async (platform: Platform, homeDir: string): Promise<void> => {
  await platform.privateDir(homeDir);
  try {
    await writeFile(join(homeDir, 'config.toml'), FIRST_CONFIG, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
};

const parts = (version: string): number[] | null => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match && match.slice(1).map(Number);
};

export const requireVersion = ({ version }: ProgramInfo): void => {
  const minimum = MIN_PROGRAM_VERSION.codex;
  const found = parts(version);
  const needed = parts(minimum) ?? [];
  if (!found) throw new OrcError('unavailable', `Could not tell which version of Codex this is ("${version}")`);
  const difference = needed.map((part, i) => (found[i] ?? 0) - part).find(d => d !== 0) ?? 0;
  if (difference < 0) throw new OrcError('unavailable', `Codex ${version} is too old. Update it to ${minimum} or newer`);
};
