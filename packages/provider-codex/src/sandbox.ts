import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SandboxCheck } from '@orc/contracts';
import { number, record } from './protocol.ts';
import { RpcError } from './rpc.ts';
import type { AppServer } from './server.ts';

const COMMAND_TIMEOUT_MS = 30_000;

/** The same rules as in a write turn. */
const POLICY = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

/** Writes both files and doesn't mind when one is refused: what is on the disk afterwards counts. */
const TRY_BOTH = `for (const file of process.argv.slice(1)) try { require('fs').writeFileSync(file, 'x') } catch {}`;

const needsSetup = (note: string): SandboxCheck => ({ state: 'needs_setup', note });

/**
 * Codex calls itself ready as soon as the setting is there. So a real command has to write in its
 * own folder and fail to write next to it. Needs no login and no model.
 *
 * Codex lets a command write in the working folder of the app-server, not in the one named with
 * the command. That is `scratchDir`, so the file outside has to be next to that.
 */
export const proveSandbox = async (server: AppServer, scratchDir: string): Promise<SandboxCheck> => {
  const folder = await mkdtemp(join(scratchDir, 'sandbox-check-'));
  const inside = join(folder, 'inside.txt');
  const outside = join(dirname(scratchDir), `sandbox-check-${randomUUID()}.txt`);
  try {
    const params = { command: [process.execPath, '-e', TRY_BOTH, inside, outside], cwd: folder, timeoutMs: COMMAND_TIMEOUT_MS, sandboxPolicy: POLICY };
    const exitCode = number(record(await server.rpc.call('command/exec', params, COMMAND_TIMEOUT_MS + 5_000)).exitCode);
    if (existsSync(outside)) return needsSetup('A test command could write outside its folder, so the Codex sandbox does not protect this computer yet.');
    if (exitCode !== 0 || !existsSync(inside)) return needsSetup(`A test command did not work in the Codex sandbox (exit code ${exitCode ?? 'unknown'}).`);
    return { state: 'ready', note: null };
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    return needsSetup(`Codex could not run a test command in its sandbox: ${error.message}`);
  } finally {
    await Promise.all([folder, outside].map(path => rm(path, { recursive: true, force: true }).catch(() => {})));
  }
};

/** Null when Codex says that its sandbox is set up. Outside Windows there is nothing to set up. */
export const missingSetup = async (server: AppServer): Promise<SandboxCheck | null> => {
  if (!server.onWindows) return null;
  const { status } = record(await server.rpc.call('windowsSandbox/readiness'));
  if (status === 'ready') return null;
  return needsSetup(status === 'updateRequired' ? 'The Codex sandbox has to be set up again after an update.' : 'The Codex sandbox is not set up for this account yet.');
};
