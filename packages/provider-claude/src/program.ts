import { isAbsolute } from 'node:path';
import { MIN_PROGRAM_VERSION, OrcError, type ProgramInfo, type ProviderDeps } from '@orc/contracts';

/** The Claude Code release that belongs to the pinned SDK. Newer ones usually work, but nobody has tried them here. */
export const TESTED_VERSION = '2.1.358';

/** Negative when `a` is older. Null when one of them isn't a version. */
export const compareVersions = (a: string, b: string): number | null => {
  const [left, right] = [a, b].map(version => /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number));
  if (!left || !right) return null;
  for (const i of [0, 1, 2]) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

/** Every use of the program goes through here, so an unusable one is refused before anything starts. */
export const createProgramLookup = ({ program, log }: Pick<ProviderDeps, 'program' | 'log'>) => {
  let warnedAbout: string | null = null;

  return async (): Promise<ProgramInfo> => {
    const found = await program();
    // The SDK runs its own bundled copy when the path is empty. That copy must never be used by accident.
    if (!isAbsolute(found.path)) throw new OrcError('unavailable', 'The location of Claude Code is not known.');

    const minimum = MIN_PROGRAM_VERSION.claude;
    const age = compareVersions(found.version, minimum);
    if (age === null) throw new OrcError('unavailable', 'Could not read the version of Claude Code.');
    if (age < 0) throw new OrcError('unavailable', `Claude Code ${found.version} is too old. Update it to ${minimum} or newer.`);

    if ((compareVersions(found.version, TESTED_VERSION) ?? 0) > 0 && warnedAbout !== found.version) {
      warnedAbout = found.version;
      log('warn', 'Claude Code is newer than the version this app was tested with', { version: found.version, tested: TESTED_VERSION });
    }
    return found;
  };
};
