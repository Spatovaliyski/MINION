import { describe, expect, it } from 'vitest';
import { buildEnv, envValue } from './environment.ts';
import { MARKER_VARIABLE } from './processTree.ts';

describe('buildEnv', () => {
  it('keeps what programs need and drops secrets and everything unknown', () => {
    const env = buildEnv('windows', {
      Path: 'C:\\bin',
      SYSTEMROOT: 'C:\\Windows',
      ANTHROPIC_API_KEY: 'x',
      ANTHROPIC_BASE_URL: 'x',
      CLAUDE_CONFIG_DIR: 'x',
      CLAUDE_CODE_ENTRYPOINT: 'x',
      CODEX_HOME: 'x',
      OPENAI_API_KEY: 'x',
      ORC_DATA_DIR: 'x',
      [MARKER_VARIABLE]: 'x',
      GITHUB_TOKEN: 'x',
      NODE_OPTIONS: 'x',
      SOMETHING_NEW: 'x',
    });
    expect(env).toEqual({ Path: 'C:\\bin', SYSTEMROOT: 'C:\\Windows' });
  });

  it("passes what leads to the owner's SSH keys only where the owner signs in", () => {
    const base = { SSH_AUTH_SOCK: '/tmp/agent', GIT_SSH_COMMAND: 'ssh -v', GITHUB_TOKEN: 'x' };
    expect(buildEnv('macos', base).SSH_AUTH_SOCK).toBeUndefined();
    const env = buildEnv('macos', base, {}, { signIn: true });
    expect(env).toMatchObject({ SSH_AUTH_SOCK: '/tmp/agent', GIT_SSH_COMMAND: 'ssh -v' });
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it('lets extra values win, whatever their spelling on Windows', () => {
    expect(buildEnv('windows', { Path: 'old' }, { PATH: 'new', CI: '1' })).toEqual({ PATH: 'new', CI: '1' });
  });

  it('puts more folders behind those of PATH', () => {
    expect(buildEnv('windows', { Path: 'C:\\bin' }, {}, { folders: ['C:\\own'] })).toEqual({ Path: 'C:\\bin;C:\\own' });
    expect(buildEnv('windows', {}, {}, { folders: ['C:\\own'] })).toEqual({ PATH: 'C:\\own' });
  });

  it('treats names as different when only the case differs on macOS', () => {
    expect(buildEnv('macos', { Path: 'x', PATH: '/bin', HOME: '/Users/me' }).Path).toBeUndefined();
  });

  it('adds the usual tool folders on macOS, once', () => {
    const { PATH } = buildEnv('macos', { PATH: '/usr/local/bin:/usr/bin', HOME: '/Users/me' });
    expect(PATH).toBe('/usr/local/bin:/usr/bin:/opt/homebrew/bin:/Users/me/.local/bin');
  });
});

describe('envValue', () => {
  it('ignores case on Windows only', () => {
    expect(envValue('windows', { Path: 'a' }, 'PATH')).toBe('a');
    expect(envValue('macos', { Path: 'a' }, 'PATH')).toBeUndefined();
  });
});
