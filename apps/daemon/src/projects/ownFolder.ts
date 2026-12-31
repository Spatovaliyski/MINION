import { realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where this very program was started from. */
export const APP_FOLDER = fileURLToPath(new URL('../..', import.meta.url));

/** With links followed and in the spelling of the disk. */
const real = (folder: string): string => {
  try {
    return realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
};

/** The way from `outer` down to `inner`, or null when `inner` is neither it nor inside it. */
const wayInto = (outer: string, inner: string): string | null => {
  const way = path.relative(real(outer), real(inner));
  return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way) ? way : null;
};

export const holds = (outer: string, inner: string): boolean => wayInto(outer, inner) !== null;

/** Whether merges into the checkout at `root` would change the files the app runs from. */
export const holdsApp = (root: string, appFolder: string): boolean => holds(root, appFolder);

/**
 * Where nothing is cloned to and no repository is made: the app's data, and the hidden folders of
 * the home folder, which hold the sign-ins and settings of programs, those of the agents included.
 */
export const isPrivate = (folder: string, dataDir: string, home = os.homedir()): boolean =>
  holds(dataDir, folder) || wayInto(home, folder)?.startsWith('.') === true;

/** Where people keep their projects, by the names these folders usually have. */
const USUAL = ['Code', 'Projects', 'Developer', 'dev', 'src', 'repos', path.join('Documents', 'GitHub'), path.join('source', 'repos')];

/** Where a cloned project would probably go: beside the latest one, or where people keep them. The home folder is always there. */
export const folderForClones = (projects: readonly string[], dataDir: string, home = os.homedir()): string =>
  [...projects.map(root => path.dirname(root)).reverse(), ...USUAL.map(name => path.join(home, name))].find(
    folder => folder !== path.parse(folder).root && statSync(folder, { throwIfNoEntry: false })?.isDirectory() && !isPrivate(folder, dataDir, home),
  ) ?? home;
