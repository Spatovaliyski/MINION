import { MIN_PROGRAM_VERSION, OrcError, type ProgramInfo, type ProgramName, type SetupView } from '@orc/contracts';
import type { Core } from '../core.ts';

/** What agents need. Tailscale is only for the phone and has its own place in the app. */
const NAMES = ['git', 'claude', 'codex'] as const;
type NeededProgram = (typeof NAMES)[number];
const INSTALL_URL: Record<NeededProgram, string> = {
  git: 'https://git-scm.com/downloads',
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli',
};

const numbers = (version: string): number[] => (/\d+(?:\.\d+)*/.exec(version)?.[0] ?? '').split('.').map(Number);
export const isOlder = (version: string, minimum: string): boolean => {
  const [have, want] = [numbers(version), numbers(minimum)];
  for (let i = 0; i < want.length; i++) {
    const difference = (have[i] ?? 0) - (want[i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
};

/** Looked up at each use: Claude Code's folder contains its version, so it moves with every update. */
export const findProgram = ({ store, platform }: Core, name: ProgramName): Promise<ProgramInfo | null> =>
  platform.findProgram(name, store.read.settings().machine.programs[name]);

export const needProgram = async (core: Core, name: ProgramName): Promise<ProgramInfo> => {
  const found = await findProgram(core, name);
  if (!found) throw new OrcError('unavailable', `The program "${name}" was not found on this computer`);
  return found;
};

/** `simulated`: the demo's agents need no program, and the page must not ask for one. */
export const readSetup = async (core: Core, simulated: boolean): Promise<SetupView> => {
  const chosen = core.store.read.settings().machine.programs;
  const programs = await Promise.all(
    NAMES.map(async (name): Promise<SetupView['programs'][number]> => {
      const found = await findProgram(core, name);
      const minVersion = name === 'git' ? null : MIN_PROGRAM_VERSION[name];
      // With a chosen path nothing else is tried, so it is that path which doesn't work.
      const status = !found ? (chosen[name] === null ? 'missing' : 'broken') : minVersion && isOlder(found.version, minVersion) ? 'too_old' : 'ok';
      const own = name === 'git' ? null : core.platform.agentPackage(name);
      const isWanted = own !== null && (status !== 'ok' || (found?.source === 'own' && isOlder(found.version, own.version)));
      return {
        name,
        path: found?.path ?? null,
        version: found?.version ?? null,
        source: found?.source ?? null,
        minVersion,
        status,
        installUrl: INSTALL_URL[name],
        // A chosen path would win over what is installed.
        offer: isWanted && chosen[name] === null ? own : null,
      };
    }),
  );
  return {
    programs,
    ready: programs.some(({ name, status }) => name === 'git' && status === 'ok'),
    hasAccount: core.store.read.accounts().length > 0,
    hasProject: core.store.read.projects().length > 0,
    demo: simulated,
  };
};
