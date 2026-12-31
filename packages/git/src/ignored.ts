import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { GitPort } from '@orc/contracts';
import type { SafeSession } from './runner.ts';

const MB = 1024 * 1024;
/** Settings and keys are small. Anything larger is probably data that a setup command should fetch. */
const MAX_FILE_MB = 20;
const MAX_TOTAL_MB = 100;
/** So that a group of them fits into one Windows command line. */
const MAX_NAME = 500;
const GROUP = 50;

const MAX_CANDIDATES = 200;
/** Names looked at inside ignored folders. */
const MAX_VISITED = 5000;
/** Folders that a tool fills and can fill again. Compared in lower case. */
const GENERATED = new Set([
  'node_modules', 'bower_components', '.pnpm-store', '.yarn', 'dist', 'build', 'out', 'coverage', 'tmp', 'temp', 'logs',
  '.next', '.nuxt', '.svelte-kit', '.astro', '.angular', '.turbo', '.nx', '.cache', '.parcel-cache', '.vite',
  '.venv', 'venv', '__pycache__', '.tox', '.nox', '.mypy_cache', '.pytest_cache', '.ruff_cache',
  'target', '.gradle', 'bin', 'obj', '.vs', 'vendor', 'pods', 'deriveddata', '.build', '.dart_tool', '.terraform',
  'library', '.godot', '.import',
]);

/** macOS can hand out an accented name in two spellings that mean the same file. */
const spelling = (name: string) => name.normalize('NFC');

const isPlain = (file: string): boolean =>
  file.length <= MAX_NAME && !/[\\\0]|^[a-z]:/i.test(file) && file.split('/').every(part => !['', '.', '..', '.git'].includes(part.toLowerCase()));

/** Looks at each part of the way, because Git walks through a Windows junction as if it were a folder. */
const lookUp = async (root: string, file: string) => {
  let place = root;
  let info;
  for (const part of file.split('/')) {
    place = path.join(place, part);
    info = await lstat(place).catch(() => null);
    if (info === null) return 'missing';
    if (info.isSymbolicLink()) return 'link';
  }
  return info!;
};

/** Windows also opens `.ENV`, `.env.` and `ENV~1`, but the rules of Git are about the real name. */
const isRealName = async (root: string, file: string): Promise<boolean> => {
  const real = await realpath(path.join(root, file)).catch(() => null);
  return real !== null && spelling(real) === spelling(path.join(await realpath(root), file));
};

/** Which of these files Git lists. */
const listed = async (session: SafeSession, files: readonly string[], options: readonly string[]): Promise<Set<string>> => {
  const found = new Set<string>();
  for (let i = 0; i < files.length; i += GROUP) {
    const { stdout } = await session.run(['ls-files', '-z', ...options, '--', ...files.slice(i, i + GROUP)]);
    for (const name of stdout.split('\0')) found.add(spelling(name));
  }
  return found;
};

/** Which of these files Git would leave out of a commit, whether they exist or not. */
const staysOut = async (session: SafeSession, files: readonly string[]): Promise<Set<string>> => {
  if (files.length === 0) return new Set();
  const { stdout } = await session.run(['check-ignore', '-z', '--stdin'], {
    // The dot keeps a name that begins with a colon a plain name, because this command can't be told to take all literally.
    input: files.map(file => `./${file}\0`).join(''),
    env: { GIT_LITERAL_PATHSPECS: '0' },
    allow: [1],
  });
  return new Set(stdout.split('\0').map(name => spelling(name.slice(2))));
};

export const copyIgnored = async (from: SafeSession, to: SafeSession, files: readonly string[]): ReturnType<GitPort['copyIgnored']> => {
  const skipped: { path: string; why: string }[] = [];
  const skip = (file: string, why: string) => void skipped.push({ path: file, why });

  const usable: string[] = [];
  let room = MAX_TOTAL_MB * MB;
  for (const file of new Set(files)) {
    if (!isPlain(file)) {
      skip(file, 'Not a plain path inside the project');
      continue;
    }
    const source = await lookUp(from.root, file);
    if (source === 'missing') skip(file, "It doesn't exist");
    else if (source === 'link') skip(file, 'It is a link or lies behind one');
    else if (!source.isFile()) skip(file, 'It is not a file');
    else if (!(await isRealName(from.root, file))) skip(file, 'Its real name is spelled differently');
    else if (source.size > MAX_FILE_MB * MB) skip(file, `It is larger than ${MAX_FILE_MB} MB`);
    else if (source.size > room) skip(file, `The files together are larger than ${MAX_TOTAL_MB} MB`);
    else {
      room -= source.size;
      usable.push(file);
    }
  }

  const ignored = await listed(from, usable, ['--others', '--ignored', '--exclude-standard']);
  const tracked = await listed(from, usable, []);
  const free: string[] = [];
  for (const file of usable) {
    const target = await lookUp(to.root, file);
    if (!ignored.has(spelling(file))) skip(file, tracked.has(spelling(file)) ? 'Git already tracks it' : "Git doesn't ignore it");
    else if (target === 'link') skip(file, 'A link is in its place in the worktree');
    else if (target !== 'missing') skip(file, 'It is already there');
    else free.push(file);
  }

  // The task's branch can have other rules, and the next commit would then take the file along.
  const safe = await staysOut(to, free);
  const copied: string[] = [];
  for (const file of free) {
    if (!safe.has(spelling(file))) {
      skip(file, "Git doesn't ignore it on this branch, so it would end up in a commit");
      continue;
    }
    const target = path.join(to.root, file);
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(from.root, file), target, constants.COPYFILE_EXCL);
      copied.push(file);
    } catch (error) {
      skip(file, `It could not be copied (${(error as NodeJS.ErrnoException).code ?? 'unknown reason'})`);
    }
  }
  return { copied, skipped };
};

const depth = (file: string) => file.split('/').length;
const isEnv = (file: string) => /(^|\/)\.env[^/]*$/.test(file);

/** Ignored files that `copyIgnored` would take, the likeliest first. Names only: nothing is opened. */
export const listCopyCandidates = async (session: SafeSession): Promise<string[]> => {
  // An ignored folder comes as one line, so Git doesn't walk through node_modules.
  const { stdout } = await session.run(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { mayTruncate: true });
  const files = new Set<string>();
  const folders: string[] = [];
  for (const line of stdout.split('\0')) {
    const name = line.replace(/\/$/, '');
    if (name === '' || name.split('/').some(part => GENERATED.has(part.toLowerCase()))) continue;
    if (line.endsWith('/')) folders.push(name);
    else files.add(name);
  }

  let visits = MAX_VISITED;
  // Grows while it runs, so folders near the top come first.
  for (const folder of folders) {
    if (visits <= 0) break;
    if (typeof (await lookUp(session.root, folder)) === 'string') continue;
    const entries = await readdir(path.join(session.root, folder), { withFileTypes: true }).catch(() => []);
    // Another repository, whose files are none of this project's business.
    if (entries.some(entry => entry.name === '.git')) continue;
    for (const entry of entries.slice(0, visits)) {
      if (entry.isFile()) files.add(`${folder}/${entry.name}`);
      else if (entry.isDirectory() && !GENERATED.has(entry.name.toLowerCase())) folders.push(`${folder}/${entry.name}`);
    }
    visits -= entries.length;
  }

  const likeliest = [...files].filter(isPlain).sort((a, b) => Number(isEnv(b)) - Number(isEnv(a)) || depth(a) - depth(b) || (a < b ? -1 : 1));
  const found: string[] = [];
  for (const file of likeliest) {
    if (found.length === MAX_CANDIDATES) break;
    const info = await lookUp(session.root, file);
    if (typeof info !== 'string' && info.isFile() && info.size <= MAX_FILE_MB * MB) found.push(file);
  }
  return found;
};
