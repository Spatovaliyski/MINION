import type { Platform } from '@orc/contracts';

/** Commands of cmd.exe itself, which are no programs. The other shell knows its own. */
const BUILT_IN = new Set(
  ('assoc break call cd chdir cls color copy date del dir echo endlocal erase exit for ftype goto if md mkdir mklink move path pause popd ' +
    'prompt pushd rd rem ren rename rmdir set setlocal shift start time title type ver verify vol').split(' '),
);

/**
 * The programs that a command line starts by their bare names. A name with a folder in it belongs to
 * the project, and when that one is missing, the task may have deleted it.
 */
export const programsIn = (line: string): string[] => {
  const names = line
    // What is quoted can contain anything, also what looks like the end of a command.
    .replace(/"[^"]*"|'[^']*'/g, '"')
    .split(/[&|;]+/)
    .map(part => part.trim().replace(/^[(@\s]+/, '').replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '').split(/[\s)]/)[0] ?? '')
    .filter(name => /^\w[\w.+-]*$/.test(name) && !BUILT_IN.has(name.toLowerCase()));
  return [...new Set(names)];
};

/**
 * Asks after a failure, because cmd.exe ends with 1 for a missing program, like any other failure, and
 * says why in the language of the computer.
 */
export const findMissingProgram = async (platform: Platform, line: string, cwd: string): Promise<string | null> => {
  for (const name of programsIn(line)) {
    // The first half answers on Windows, the second everywhere else.
    const search = platform.shell(`where ${name} || command -v ${name}`, { cwd, env: platform.minimalEnv(), owner: null });
    search.stdin.end();
    if ((await search.exit).code !== 0) return name;
  }
  return null;
};
