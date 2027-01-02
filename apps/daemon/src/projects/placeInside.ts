import type { Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { OrcError } from '@orc/contracts';
import { inTurn, move, plain } from './replaceInside.ts';

/** What Windows refuses in a name or reads in another way, such as a dot at the end, which it drops. A project moves between systems. */
const ODD_NAME = /[<>:"|?*\\/\p{Cc}]|[. ]$|^ /u;
const DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i;
/** Git's own folder, also by the short name that Windows gives it. A Mac looks past letters that can't be seen. */
const isGits = (name: string): boolean => /^(?:\.git|git~\d+)$/i.test(name.replace(/\p{Cf}/gu, ''));

const isPlainName = (name: string): boolean => name !== '' && name.length <= 255 && !ODD_NAME.test(name) && !DEVICE_NAME.test(name) && !isGits(name);

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? '';
const refused = () => new OrcError('rule_broken', 'This can not be done here');
const taken = () => new OrcError('conflict', 'There is something of this name already');

/** Of the thing itself, and not of what a link leads to. Null when there is nothing. */
const look = (place: string): Promise<Stats | null> =>
  lstat(place).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null;
    throw refused();
  });

/** A folder inside of `top`, step by step, so that no link on the way is followed. `made`: gets those that were missing. */
const needFolder = async (top: string, parts: readonly string[], made: string[] | null): Promise<string> => {
  // The folder itself must not have been put aside for a link to another one.
  if (!(await look(top))?.isDirectory()) throw refused();
  let place = await realpath(top);
  for (const part of parts) {
    place = path.join(place, part);
    let found = await look(place);
    if (found === null && made !== null) {
      await mkdir(place).then(
        () => made.push(place),
        (error: unknown) => {
          if (codeOf(error) !== 'EEXIST') throw refused();
        },
      );
      found = await look(place);
    }
    if (!found?.isDirectory()) throw refused();
  }
  const real = await realpath(place);
  if (plain(real) !== plain(place)) throw refused();
  return real;
};

/** Takes the name, and never one that is taken. */
const claim = async (place: string): Promise<void> => {
  try {
    await (await open(place, 'wx')).close();
  } catch (error) {
    if (codeOf(error) === 'EEXIST') throw taken();
    throw new OrcError('unavailable', 'This file could not be written');
  }
};
/** Only while nobody has written into it. */
const release = async (place: string): Promise<void> => {
  const found = await look(place);
  if (found?.isFile() && found.size === 0) await rm(place, { force: true });
};

/** An empty file, with the folders on the way that are missing. `path`: as the folders are really written. */
export const makeInside = (folder: string, file: string): Promise<{ path: string; undo(): Promise<void> }> =>
  inTurn(async () => {
    const parts = file.split('/');
    if (!parts.every(isPlainName)) throw refused();
    const made: string[] = [];
    const undoFolders = async () => {
      // Stops at the first that somebody has put something into.
      for (const place of made.toReversed()) await rmdir(place).catch(() => {});
    };
    try {
      const parent = await needFolder(folder, parts.slice(0, -1), made);
      const place = path.join(parent, parts.at(-1)!);
      await claim(place);
      return {
        path: path.relative(await realpath(folder), place).split(path.sep).join('/'),
        undo: () =>
          inTurn(async () => {
            await release(place).catch(() => {});
            await undoFolders();
          }),
      };
    } catch (error) {
      await undoFolders();
      throw error;
    }
  });

/** Gives a file or a folder another name where it is. Nothing is ever written over. */
export const renameInside = (folder: string, file: string, name: string): Promise<void> =>
  inTurn(async () => {
    const parts = file.split('/');
    const old = parts.at(-1)!;
    if (!isPlainName(name) || parts.some(isGits)) throw refused();
    if (name === old) throw taken();
    const parent = await needFolder(folder, parts.slice(0, -1), null);
    const from = path.join(parent, old);
    const to = path.join(parent, name);
    const source = await look(from);
    if (source === null) throw new OrcError('not_found', 'This file does not exist here');
    if (!source.isFile() && !source.isDirectory()) throw refused();

    const there = await look(to);
    if (there !== null) {
      // Most disks of Windows and a Mac find it under both names when only capital letters change.
      const isItself = plain(old) === plain(name) && there.ino === source.ino && there.dev === source.dev && !(await readdir(parent)).includes(name);
      if (!isItself) throw taken();
      return move(from, to);
    }
    // No system puts a folder in the place of a file or of a folder that holds something.
    if (source.isDirectory()) return move(from, to);
    // Renaming alone would replace a file that an agent makes at this moment.
    await claim(to);
    try {
      await move(from, to);
    } catch (error) {
      await release(to).catch(() => {});
      throw error;
    }
  });

/** Whether another repository, such as a submodule, has been fetched to this place. */
export const hasRepository = async (folder: string, place: string): Promise<boolean> => (await lstat(path.join(folder, place, '.git')).catch(() => null)) !== null;
