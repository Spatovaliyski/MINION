import type { Platform, ProviderAdapter, ProviderId } from '@orc/contracts';
import { createFakeProvider } from '@orc/provider-fake';

const SLEEP = 'setTimeout(() => {}, 90_000)';
/** Detached, because Node on Windows takes its other children along when it dies. */
const PROGRAM = `
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, ['-e', ${JSON.stringify(SLEEP)}], { stdio: 'ignore', detached: true, windowsHide: true });
  child.unref();
  console.log(JSON.stringify([process.pid, child.pid]));
  ${SLEEP};
`;

/** Agents that say something, start a program that never ends, and wait for ever. */
export const withRealProgram = (platform: Platform, onPids: (pids: number[]) => void): Record<ProviderId, ProviderAdapter> => {
  const make = (provider: ProviderId): ProviderAdapter => {
    const fake = createFakeProvider({
      provider,
      signedInByDefault: true,
      scripts: [
        {
          name: 'working',
          steps: [
            { type: 'text', text: 'Half an ', chunkSize: 4, chunkDelayMs: 10 },
            { type: 'text', text: 'answer that is never finished', chunkSize: 6, chunkDelayMs: 400 },
            { type: 'hang' },
          ],
        },
      ],
    });
    return {
      ...fake,
      run: (request, approve) => {
        const program = platform.spawn(process.execPath, ['-e', PROGRAM], {
          cwd: request.cwd,
          env: platform.minimalEnv(),
          owner: { kind: provider, accountId: request.account.id, turnId: request.turnId },
        });
        program.onStdout(chunk => onPids(JSON.parse(Buffer.from(chunk).toString()) as number[]));
        return fake.run(request, approve);
      },
    };
  };
  return { claude: make('claude'), codex: make('codex') };
};
