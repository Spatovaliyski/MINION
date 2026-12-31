import type { Platform } from '@orc/contracts';

/** For throwaway repositories. Nothing of the developer's own Git settings applies. */
export const runGit = async (platform: Platform, cwd: string, ...args: string[]): Promise<string> => {
  const git = await platform.findProgram('git');
  if (!git) throw new Error('Git is needed for this test');
  const env = platform.minimalEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
  const result = await platform.exec(git.path, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, env, timeoutMs: 20_000 });
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};
