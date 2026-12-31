/**
 * Making a repository out of a folder. The owner sees what the first commit would hold and says yes
 * to exactly that. What probably holds a key, is very large or is filled by a tool stays out, and is
 * named in .gitignore so that it doesn't get in later.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, statSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OrcError, type AddProjectProblem, type FirstCommitPreview, type LeftOutReason } from '@orc/contracts';
import type { Git, LooseFiles } from '@orc/git';
import { looksSecret } from '../brain/secrets.ts';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { redact } from '../redact.ts';
import { refusal } from './locate.ts';
import { APP_FOLDER, holds, isPrivate } from './ownFolder.ts';

const MB = 1024 * 1024;
/** Larger files are mostly data or media, and Git keeps every version of them for ever. */
const LARGE_BYTES = 10 * MB;
/** A project without a .gitignore that has more is probably not one project. */
const MAX_FILES = 20_000;
const MAX_DETAIL = 600;

/** Folders that a tool fills and can fill again. */
const TOOL_FOLDERS = [
  'node_modules', 'bower_components', '.pnpm-store', '.venv', 'venv', '__pycache__', '.gradle', '.terraform', '.dart_tool',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.pytest_cache', '.mypy_cache', '.ruff_cache',
].map(name => `${name}/`);

/**
 * Names that mean something else elsewhere, so they count only beside the files of their tool.
 * The first group of `file` is the folder of the project that uses it.
 */
const ONLY_BESIDE: readonly { file: RegExp; folders: string[] }[] = [
  { file: /^(.*\/)?(?:Cargo\.toml|pom\.xml)$/, folders: ['target/'] },
  { file: /^(.*\/)?composer\.json$/, folders: ['vendor/'] },
  { file: /^(.*\/)?Podfile$/, folders: ['Pods/'] },
  { file: /^(.*\/)?[^/]*\.(?:sln|slnx|csproj)$/, folders: ['bin/', 'obj/'] },
  // Unity fills these only at the top of its project.
  { file: /^(.*\/)?ProjectSettings\/ProjectVersion\.txt$/, folders: ['/Library/', '/Temp/', '/Obj/', '/Logs/'] },
];

/** Made to be shared, to show which keys there are. */
const EXAMPLE = /\.(example|sample|template|dist)$/i;

/** A line of .gitignore that means exactly this path. */
const lineFor = (file: string): string => `/${file.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`;

/** What the tools of these files fill: at the top as anywhere, further down only beside them. */
const besideFor = (files: readonly string[]): string[] => [
  ...new Set(
    files.flatMap(file =>
      ONLY_BESIDE.flatMap(tool => {
        const found = tool.file.exec(file);
        if (!found) return [];
        const [, project = ''] = found;
        return project === '' ? tool.folders : tool.folders.map(folder => lineFor(`${project}${folder.replace(/^\//, '')}`));
      }),
    ),
  ),
];

/** The patterns that matched, as the lines that keep these folders out. */
const patternsFor = (folders: readonly string[], patterns: readonly string[]): string[] => {
  const nameOf = (entry: string) => entry.split('/').filter(Boolean).at(-1)!.toLowerCase();
  const names = new Set(folders.map(nameOf));
  const lines = new Set(folders.map(folder => lineFor(folder).toLowerCase()));
  return patterns.filter(pattern => (pattern.startsWith('/') ? lines.has(pattern.toLowerCase()) : names.has(nameOf(pattern))));
};

interface Plan {
  files: string[];
  large: string[];
  /** Without the large files. */
  ignore: string[];
  preview: FirstCommitPreview;
}

export const createFirstCommit = ({ platform, log }: Core, git: Pick<Git, 'inspect' | 'isUnborn' | 'looseFiles' | 'firstCommit'>, appFolder = APP_FOLDER): { handlers: Handlers } => {
  /** One at a time, or a second click would meet the half-made repository of the first. */
  let isCommitting = false;

  /** The folder, when it may become a repository. */
  const check = async (rootPath: string): Promise<string> => {
    if (!path.isAbsolute(rootPath)) throw refusal('invalid', 'not_absolute', 'Enter the full path of the folder');
    const folder = path.resolve(rootPath);
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw refusal('not_found', 'no_folder', 'There is no such folder');
    // Also one that is inside a repository, or is the inside of one without a checkout.
    const isBare = existsSync(path.join(folder, 'HEAD')) && existsSync(path.join(folder, 'objects'));
    const own = lstatSync(path.join(folder, '.git'), { throwIfNoEntry: false });
    const found = await git.inspect(folder);
    // One without a commit can't be added, so it gets its first commit here: an empty one that was
    // cloned, or what a crash left.
    const isUnborn = own?.isDirectory() === true && found !== null && holds(found.root, folder) && holds(folder, found.root) && (await git.isUnborn(folder));
    if (isBare || ((own || found) && !isUnborn)) throw refusal('conflict', 'has_repository', 'This folder has a Git repository already');
    const dataDir = platform.dataDir();
    if (folder === path.parse(folder).root || holds(folder, os.homedir()) || holds(folder, dataDir) || isPrivate(folder, dataDir)) {
      throw refusal('rule_broken', 'private_folder', 'This folder holds more than a project. Choose the folder of the project itself');
    }
    if (holds(folder, appFolder)) throw refusal('rule_broken', 'runs_app', 'The app itself runs from this folder');
    return folder;
  };

  /** Looks twice where the first look shows that there is more to leave out. */
  const look = async (folder: string): Promise<{ excludes: string[]; loose: LooseFiles | null }> => {
    const loose = await git.looseFiles(folder, TOOL_FOLDERS);
    const beside = besideFor(loose?.files ?? []);
    const excludes = [...TOOL_FOLDERS, ...beside];
    return { excludes, loose: beside.length > 0 ? await git.looseFiles(folder, excludes) : loose };
  };

  const plan = async (folder: string): Promise<Plan> => {
    const { excludes, loose } = await look(folder);
    if (!loose || loose.files.length > MAX_FILES) {
      throw refusal('rule_broken', 'too_many', 'There are too many files here. Add a .gitignore, or make the repository yourself');
    }
    const files: string[] = [];
    const large: string[] = [];
    const secret: string[] = [];
    const repository: string[] = [];
    let bytes = 0;
    let largeBytes = 0;
    for (const file of loose.files) {
      if (file.endsWith('/')) repository.push(file);
      else if (looksSecret(file) && !EXAMPLE.test(file)) secret.push(file);
      else {
        const info = await lstat(path.join(folder, file)).catch(() => null);
        if (!info) continue;
        if (info.size > LARGE_BYTES) {
          large.push(file);
          largeBytes += info.size;
        } else {
          files.push(file);
          bytes += info.size;
        }
      }
    }
    const links = loose.links.map(link => `${link}/`);
    const group = (why: LeftOutReason, paths: string[], size = 0) => (paths.length > 0 ? [{ why, count: paths.length, bytes: size, paths: paths.slice(0, MAX_FILES) }] : []);
    const fingerprint = createHash('sha256').update(JSON.stringify([files, large, secret, repository, links, loose.excluded])).digest('hex');
    return {
      files,
      large,
      // A link is a file to Git, so its line has no slash at the end.
      ignore: [...patternsFor(loose.excluded, excludes), ...[...secret, ...repository, ...loose.links].map(lineFor)],
      preview: {
        folder,
        fingerprint,
        files: { count: files.length, bytes, paths: files },
        leftOut: [
          ...group('secret', secret),
          ...group('large', large, largeBytes),
          ...group('dependencies', loose.excluded),
          ...group('repository', repository),
          ...group('link', links),
          ...group('ignored', loose.ignored),
        ],
      },
    };
  };

  return {
    handlers: {
      previewFirstCommit: async ({ body }) => (await plan(await check(body.rootPath))).preview,
      makeFirstCommit: async ({ body: { rootPath, fingerprint, includeLarge } }) => {
        if (isCommitting) throw new OrcError('busy', 'A first commit is being made already');
        isCommitting = true;
        try {
          const folder = await check(rootPath);
          const { files, large, ignore, preview } = await plan(folder);
          if (preview.fingerprint !== fingerprint) throw refusal('stale', 'changed', 'The files have changed. Look at the list again');
          try {
            await git.firstCommit(folder, includeLarge ? { files: [...files, ...large], ignore } : { files, ignore: [...ignore, ...large.map(lineFor)] });
          } catch (error) {
            log('warn', 'A first commit could not be made', describeError(error));
            // The owner has to know what to change, such as which files to rename.
            const detail = redact(error instanceof Error ? error.message : String(error)).slice(0, MAX_DETAIL);
            const problem: AddProjectProblem = { reason: 'commit_failed', repositories: [], detail };
            throw new OrcError(error instanceof OrcError ? error.code : 'internal', 'The first commit could not be made', problem);
          }
          return { ok: true };
        } finally {
          isCommitting = false;
        }
      },
    },
  };
};
