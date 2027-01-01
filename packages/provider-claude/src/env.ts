import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { agentTempName, APP_SLUG, type ProviderAccount } from '@orc/contracts';

/** Where Claude Code finds Git Bash. The only variable of its own that may come from outside. */
const GIT_BASH = 'CLAUDE_CODE_GIT_BASH_PATH';

const TEMP_NAMES = new Set(['TEMP', 'TMP', 'TMPDIR']);

/** `lentCwd`: the folder of work for another computer. It gets a place of its own, because its commands may read all of it. */
export const tempDirOf = (scratchDir: string, account: ProviderAccount, lentCwd?: string): string => {
  const own = join(scratchDir, agentTempName(account));
  return lentCwd === undefined ? own : join(own, `lent-${createHash('sha256').update(lentCwd).digest('hex').slice(0, 12)}`);
};

/**
 * One temporary folder per account, so that the app can tell what its agents left and delete it.
 * Never emptied here: another turn of the same account may be using it.
 */
export const makeTempDir = async (scratchDir: string, account: ProviderAccount, lentCwd?: string): Promise<string> => {
  const temp = tempDirOf(scratchDir, account, lentCwd);
  await mkdir(temp, { recursive: true });
  return temp;
};

/**
 * The same environment for turns, checks, sign-in and sign-out. Several variables outrank the
 * login in the account's folder, so one of them left in would silently use another account.
 */
export const claudeEnv = (base: Record<string, string>, account: ProviderAccount, apiKey: string | null, temp: string): Record<string, string> => {
  const env = Object.fromEntries(
    Object.entries(base)
      .filter(([name]) => name.toUpperCase() === GIT_BASH || !/^(ANTHROPIC|CLAUDE)/i.test(name))
      // For the programs that an agent starts.
      .map(([name, value]) => [name, TEMP_NAMES.has(name.toUpperCase()) ? temp : value]),
  );
  // For Claude Code itself, which reads this one only from its environment and not from settings.
  env.CLAUDE_CODE_TMPDIR = temp;
  env.CLAUDE_CONFIG_DIR = account.homeDir;
  // Named Anthropic profiles are otherwise shared by all accounts, and an active one outranks the login.
  env.ANTHROPIC_CONFIG_DIR = join(account.homeDir, 'anthropic');
  // See TODO_TOOL in todo.ts. An agent gets that one only when its turn asks for it.
  env.CLAUDE_CODE_ENABLE_TASKS = '0';
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  env.DISABLE_AUTOUPDATER = '1';
  // How to commit and open pull requests. Here the app commits, and agents are told not to.
  env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS = '1';
  // Connectors of the owner's login could do things that no gate would see.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `${APP_SLUG}/0.1.0`;
  // Some failures to start are otherwise only described on stderr.
  env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS = '1';
  if (apiKey !== null) {
    env.ANTHROPIC_API_KEY = apiKey;
    // Keeps the key away from the commands an agent runs.
    env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = '1';
  }
  return env;
};
