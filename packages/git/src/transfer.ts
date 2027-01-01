import { createHash } from 'node:crypto';
import { createReadStream, closeSync, openSync, writeSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  APP_SLUG,
  LINK_MAX_PACK_BYTES,
  LINK_MAX_RETURNED_COMMITS,
  LINK_MAX_RETURNED_PACK_BYTES,
  MIN_FREE_DISK_BYTES,
  OrcError,
  type Platform,
  type Sha,
} from '@orc/contracts';
import { createQuarantine, movePackIn, needRoom, readable, spool } from './quarantine.ts';
import { diskFull, isDiskFull, reasonIn, SHA, WRITE_TIMEOUT_MS, type PipeOptions, type Runner, type SafeSession } from './runner.ts';
import { treeChecker } from './trees.ts';
import type { createWorktrees } from './worktrees.ts';

/**
 * Commits that go from one computer to another as a pack, without any remote: neither address nor settings,
 * hooks, attributes or refs of the other side come along. What arrives is hostile until all of it is checked.
 */

export interface TransferLimits {
  /** As it travels. */
  packBytes: number;
  /** All files, folders and commits, unpacked. */
  totalBytes: number;
  /** One of them, unpacked. */
  fileBytes: number;
  /** How many of them. */
  entries: number;
  commits: number;
}

/** The work of one job, from a helper. */
export const RETURNED_LIMITS: Readonly<TransferLimits> = {
  packBytes: LINK_MAX_RETURNED_PACK_BYTES,
  totalBytes: 1024 ** 3,
  fileBytes: 100 * 1024 ** 2,
  entries: 100_000,
  commits: LINK_MAX_RETURNED_COMMITS,
};

/** A whole project with its history, from its main. */
export const PROJECT_LIMITS: Readonly<TransferLimits> = {
  packBytes: LINK_MAX_PACK_BYTES,
  totalBytes: 32 * 1024 ** 3,
  fileBytes: 512 * 1024 ** 2,
  // Every id is held in memory.
  entries: 1_000_000,
  commits: 1_000_000,
};

/**
 * What went wrong, for the caller to act on. disk: no space. too_large: over a limit. damaged: cut off, incomplete,
 * or not what was agreed. paths: a name that is dangerous on Windows or a Mac. moved: the ref is not where it was
 * expected. checked_out: a folder is on this branch. ref: no name that commits may arrive under. shallow: the
 * repository lacks part of its own history.
 */
export type TransferProblem = 'disk' | 'too_large' | 'damaged' | 'paths' | 'moved' | 'checked_out' | 'ref' | 'shallow';
const PROBLEMS: readonly string[] = ['disk', 'too_large', 'damaged', 'paths', 'moved', 'checked_out', 'ref', 'shallow'] satisfies TransferProblem[];

/** Null for anything else, such as a broken connection or a missing Git. */
export const transferProblem = (error: unknown): TransferProblem | null => {
  const reason = error instanceof OrcError ? (error.details as { reason?: unknown } | undefined)?.reason : undefined;
  return typeof reason === 'string' && PROBLEMS.includes(reason) ? (reason as TransferProblem) : null;
};

interface Common {
  /** For folders of this transfer, on any disk. One per other computer, and never shared with anything else. */
  quarantine: string;
  signal?: AbortSignal;
  /** Free disk space that has to remain. */
  keepFree?: number;
}

export interface PackOptions extends Common {
  /** Full ids. All their history goes along. */
  heads: readonly Sha[];
  /** What the other side says it has. Only the part of it counts that belongs to the history of `heads`. */
  have: readonly Sha[];
  maxBytes: number;
}

export interface OutgoingPack {
  bytes: number;
  /** In hex. */
  sha256: string;
  /** How many of them the other side doesn't have yet. */
  commits: number;
  read(): AsyncIterable<Uint8Array>;
  /** Always call it, also after a failure. */
  remove(): Promise<void>;
}

export interface ReceivedRef {
  /** Chosen on this computer, never taken from the other one. `taskRef` or `receivedRef`. */
  ref: string;
  head: Sha;
  /** Where it is now. Null when it doesn't exist yet. */
  expected: Sha | null;
}

export interface ReceiveOptions extends Common {
  pack: AsyncIterable<Uint8Array>;
  /** All of them move, or none. */
  refs: readonly ReceivedRef[];
  /**
   * All heads descend from it, and nothing may come that isn't new since then. Null only where the other side is the
   * main and sends the project itself.
   */
  base: Sha | null;
  limits?: TransferLimits;
}

export interface Transfer {
  /** Exactly the commits that `have` lacks, also those that were never pushed. Complete in itself, never thin. */
  packCommits(repo: string, options: PackOptions): Promise<OutgoingPack>;
  /**
   * Takes commits into the repository and moves the refs, or changes nothing. `signal` counts until the refs move,
   * so abort it as soon as the work isn't wanted any more.
   */
  receiveCommits(repo: string, options: ReceiveOptions): Promise<void>;
  /** The last commits of what was received and of the tasks here, newest first, to tell the sender what it can leave out. */
  receivedHeads(repo: string, limit: number): Promise<Sha[]>;
  /**
   * An empty repository for a project of another computer, in a folder that is empty or not there yet. On no
   * usable branch: work happens in worktrees. `sample`: any commit of the project, for the kind of its ids.
   */
  makeCopy(folder: string, sample: Sha): Promise<void>;
  /** Which of these commits are not in the history of `tips`, for a list that is too long to ask one by one. */
  notIn(repo: string, tips: readonly Sha[], shas: Iterable<Sha>): Promise<Set<Sha>>;
  /** At the start: deletes what a crash has left in this quarantine, and nothing else. */
  clearTransfers(quarantine: string): Promise<void>;
}

const TASK_REFS = `refs/heads/${APP_SLUG}/`;
const RECEIVED_REFS = `refs/${APP_SLUG}/received/`;
/** One part only, so that no name leads to another folder of refs. */
const RECEIVABLE = new RegExp(`^(?:${TASK_REFS}|${RECEIVED_REFS})[\\p{L}\\p{N}_-][\\p{L}\\p{N}\\p{M}_-]{0,199}$`, 'u');

/** Where the work on a task arrives. `branch` is a name that `taskBranch` made. */
export const taskRef = (branch: string): string => `refs/heads/${branch}`;
/** Where a commit is kept that is no branch here, such as the base of a project that belongs to another computer. */
export const receivedRef = (name: string): string => `${RECEIVED_REFS}${name}`;

/** Windows and most Macs take two spellings of a ref for the same file. */
const folded = (ref: string) => ref.normalize('NFC').toLowerCase();

const damaged = (message: string) => new OrcError('rule_broken', message, { reason: 'damaged' });
const tooLarge = (what: string) => new OrcError('rule_broken', `These commits are too large: ${what}`, { reason: 'too_large' });
const noRepeats = <T>(list: readonly T[]): T[] => [...new Set(list)];

const requireShas = (shas: readonly string[]) => {
  for (const sha of shas) if (!SHA.test(sha)) throw new OrcError('invalid', `Not a full commit SHA: ${sha}`);
  if (new Set(shas.map(sha => sha.length)).size > 1) throw new OrcError('invalid', 'These commit SHAs are of two kinds');
};

/** Calls `onLine` for every line of an output that is too long to keep. */
const byLine = (onLine: (line: string) => void) => {
  let rest = '';
  return (chunk: Uint8Array) => {
    const lines = (rest + Buffer.from(chunk).toString('latin1')).split('\n');
    rest = lines.pop()!;
    for (const line of lines) onLine(line);
  };
};

/** Git reads quotes around a folder whose name holds the character between two folders. */
const quoted = (folder: string) => `"${folder.replaceAll('\\', '/').replaceAll('"', '\\"')}"`;

export interface TransferParts {
  platform: Pick<Platform, 'removeDir'>;
  runner: Runner;
  worktrees: ReturnType<typeof createWorktrees>;
  /** One after another for each repository, with programs of its configuration switched off. */
  write<T>(cwd: string, job: (session: SafeSession) => Promise<T>): Promise<T>;
}

export const createTransfer = ({ platform, runner, worktrees, write }: TransferParts): Transfer => {
  const quarantine = createQuarantine(platform);

  const piper = (session: SafeSession, env: Record<string, string>) => (args: readonly string[], options: PipeOptions = {}) =>
    runner.pipe(session.root, args, { ...options, config: [...session.overrides, ...(options.config ?? [])], env: { ...env, ...options.env } });
  type Pipe = ReturnType<typeof piper>;

  /** An old way to give commits other parents. There is no file of this name. */
  const noGrafts = (folder: string) => ({ GIT_GRAFT_FILE: path.join(folder, 'grafts') });

  const objectsOf = async (session: SafeSession): Promise<string> =>
    (await session.run(['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).stdout.replace(/\r?\n$/, '');

  const requireWhole = async (session: SafeSession) => {
    if ((await session.run(['rev-parse', '--is-shallow-repository'])).stdout.trim() === 'false') return;
    throw new OrcError('rule_broken', 'This repository lacks part of its history (a shallow clone). Get the rest with "git fetch --unshallow"', { reason: 'shallow' });
  };

  const makePack = async (session: SafeSession, folder: string, { heads, have, maxBytes, signal, keepFree = MIN_FREE_DISK_BYTES }: PackOptions): Promise<Omit<OutgoingPack, 'remove'>> => {
    const pipe = piper(session, noGrafts(folder));
    const wants = noRepeats(heads);
    // Anything else it names stays unanswered: it would learn which other commits are here.
    const asked = new Set(have);
    const known: string[] = [];
    let commits = 0;
    await pipe(['rev-list', '--stdin'], { input: `${wants.join('\n')}\n`, signal, onOutput: byLine(line => void (asked.has(line) && known.push(line))) });
    const revs = [...wants, ...known.map(sha => `^${sha}`)].map(line => `${line}\n`).join('');
    await pipe(['rev-list', '--stdin'], { input: revs, signal, onOutput: byLine(() => void (commits += 1)) });

    await needRoom(folder, keepFree);
    const file = path.join(folder, 'pack');
    const hash = createHash('sha256');
    const handle = openSync(file, 'wx', 0o600);
    let bytes = 0;
    try {
      await pipe(['pack-objects', '--revs', '--stdout', '--delta-base-offset', '-q'], {
        config: [['pack.packSizeLimit', '0']],
        input: revs,
        signal,
        // Written at once: Git can't be told to wait, and the pieces would pile up in memory.
        onOutput: chunk => {
          bytes += chunk.byteLength;
          if (bytes > maxBytes) throw tooLarge(`more than ${maxBytes} bytes`);
          hash.update(chunk);
          for (let at = 0; at < chunk.byteLength; ) at += writeSync(handle, chunk, at);
        },
      });
    } finally {
      closeSync(handle);
    }
    return { bytes, sha256: hash.digest('hex'), commits, read: () => createReadStream(file) };
  };

  /**
   * Lets Git read the pack and check every object. Returns the id that Git names such a pack by. From a file and
   * not with `--stdin`: a pack would pile up in memory while Git is busy. Git checks the same, never completes a
   * thin pack, and also refuses what follows the end.
   */
  const indexPack = async (pipe: Pipe, file: string, { packBytes, fileBytes }: TransferLimits, signal?: AbortSignal): Promise<string> => {
    let output = '';
    const result = await pipe(['index-pack', '--strict', `--max-input-size=${packBytes}`, '--threads=2', file], {
      config: [
        // Larger files are never held in memory as a whole. They are refused afterwards, by their size.
        ['core.bigFileThreshold', String(fileBytes)],
        ['pack.writeReverseIndex', 'false'],
      ],
      // A few bytes can announce a file of many gigabytes.
      env: { GIT_ALLOC_LIMIT: String(fileBytes + 64 * 1024 ** 2) },
      signal,
      allow: 'any',
      maxBytes: 1024,
      onOutput: chunk => void (output += Buffer.from(chunk).toString()),
    });
    if (result.code !== 0) {
      if (isDiskFull(result.stderr)) throw diskFull();
      if (/attempting to allocate \d+ over limit/.test(result.stderr)) throw tooLarge(`a file has more than ${fileBytes} bytes`);
      if (/exceeds maximum allowed size/.test(result.stderr)) throw tooLarge(`more than ${packBytes} bytes`);
      throw damaged(`The commits did not arrive as they were sent: ${reasonIn(result.stderr)}`);
    }
    const id = output.trim();
    if (!SHA.test(id)) throw new OrcError('internal', 'Git gave an answer that makes no sense: git index-pack');
    return id;
  };

  /** Everything in the pack, which is all that `alone` sees, by its real size. */
  const listObjects = async (alone: Pipe, limits: TransferLimits, signal?: AbortSignal): Promise<{ all: Set<string>; trees: string[] }> => {
    const all = new Set<string>();
    const trees: string[] = [];
    let total = 0;
    let commits = 0;
    await alone(['cat-file', '--batch-all-objects', '--unordered', '--batch-check=%(objecttype) %(objectsize) %(objectname)'], {
      signal,
      onOutput: byLine(line => {
        const [type = '', size = '', id = ''] = line.split(' ');
        if (!SHA.test(id) || !/^\d+$/.test(size)) throw damaged("The commits can't be read");
        total += Number(size);
        if (Number(size) > limits.fileBytes) throw tooLarge(`a file has ${size} bytes, and ${limits.fileBytes} are allowed`);
        if (total > limits.totalBytes) throw tooLarge(`more than ${limits.totalBytes} bytes when unpacked`);
        if (type === 'commit' && (commits += 1) > limits.commits) throw tooLarge(`more than ${limits.commits} commits`);
        all.add(id);
        if (type === 'tree') trees.push(id);
      }),
    });
    return { all, trees };
  };

  const checkNames = async (alone: Pipe, trees: readonly string[], signal?: AbortSignal) => {
    if (trees.length === 0) return;
    const checker = treeChecker(trees.length, trees[0]!.length / 2);
    await alone(['cat-file', '--batch', '--buffer'], { input: trees.map(id => `${id}\n`).join(''), signal, onOutput: checker.push });
    if (checker.missing() > 0) throw damaged("The folders of these commits can't be read");
  };

  /** What belongs to the heads, and nothing else, with all of it there. */
  const checkContent = async (pipe: Pipe, here: Pipe, all: ReadonlySet<string>, { refs, base, signal }: ReceiveOptions) => {
    const heads = noRepeats(refs.map(({ head }) => head));
    const ask = async (send: Pipe, ids: readonly string[]): Promise<string[]> => {
      const answers: string[] = [];
      await send(['cat-file', '--batch-check=%(objecttype)'], { input: ids.map(id => `${id}\n`).join(''), signal, onOutput: byLine(line => void answers.push(line)) });
      return answers;
    };
    if (!(await ask(pipe, heads)).every(type => type === 'commit')) throw damaged('The commits that were announced did not come');

    const complete = await pipe(['rev-list', '--objects', '--quiet', '--stdin', '--not', '--all'], { input: `${heads.join('\n')}\n`, signal, allow: 'any' });
    if (complete.code !== 0) throw damaged(`Part of the commits is missing: ${reasonIn(complete.stderr)}`);

    if (base !== null) {
      if ((await ask(here, [base]))[0] !== 'commit') throw new OrcError('not_found', `There is no commit ${base}`);
      for (const head of heads) {
        if ((await pipe(['merge-base', '--is-ancestor', base, head], { allow: [1], signal })).code !== 0) throw damaged('These commits do not build on the commit that was sent');
      }
    }
    const extra = new Set(all);
    await pipe(['rev-list', '--objects', '--no-object-names', '--stdin'], {
      input: [...heads, ...(base === null ? [] : [`^${base}`])].map(line => `${line}\n`).join(''),
      signal,
      onOutput: byLine(line => void extra.delete(line)),
    });
    // A file that goes back to what it was in the base comes again, because the sender only leaves out what it knows is here.
    if (extra.size > 0 && (await ask(here, [...extra])).some(answer => answer.endsWith(' missing'))) {
      throw damaged('More came than the commits that were announced');
    }
  };

  const requireFree = async (session: SafeSession, refs: readonly ReceivedRef[]) => {
    const { stdout } = await session.run(['for-each-ref', '--format=%(objectname) %(symref) %(refname)', TASK_REFS, RECEIVED_REFS]);
    const present = new Map(
      stdout.split('\n').filter(line => line !== '').map(line => {
        const [sha = '', symref = '', ...name] = line.split(' ');
        return [folded(name.join(' ')), { sha, symref, name: name.join(' ') }] as const;
      }),
    );
    const branches = refs.filter(({ ref }) => ref.startsWith('refs/heads/')).map(({ ref }) => ref.slice('refs/heads/'.length));
    const folders = branches.length > 0 ? await worktrees.list(session) : [];
    for (const branch of branches) {
      const holder = folders.find(entry => entry.branch !== null && folded(entry.branch) === folded(branch)) ?? (await worktrees.rebasing(session, folders, branch));
      // Its files would stay as they were, and the next commit there would undo what came.
      if (holder) throw new OrcError('conflict', `The branch ${branch} is checked out in ${holder.path}`, { reason: 'checked_out', checkout: holder.path });
    }
    for (const { ref, expected } of refs) {
      const found = present.get(folded(ref));
      if (found !== undefined && (found.symref !== '' || found.name !== ref)) {
        throw new OrcError('conflict', `Another ref is in the way: ${found.name}${found.symref === '' ? '' : `, which stands for ${found.symref}`}`, { reason: 'ref' });
      }
      const actual = found?.sha ?? null;
      if (actual !== expected) throw new OrcError('stale', `${ref} has moved since the commits were asked for`, { reason: 'moved', ref, actual });
    }
  };

  /**
   * Git first locks the refs and compares them with what is expected. Only then does `moveIn` make the objects part
   * of the repository, so that a ref which somebody else has just moved leaves nothing behind.
   */
  const moveRefs = async (session: SafeSession, pipe: Pipe, refs: readonly ReceivedRef[], moveIn: () => Promise<void>) => {
    let ready: () => void;
    const prepared = new Promise<void>(resolve => {
      ready = resolve;
    });
    const commands = async function* () {
      yield `start\n${refs.map(({ ref, head, expected }) => `option no-deref\nupdate ${ref} ${head} ${expected ?? '0'.repeat(head.length)}\n`).join('')}prepare\n`;
      // Never, when Git refuses. It has ended then, and nobody waits for this.
      await prepared;
      await moveIn();
      yield 'commit\n';
    };
    const result = await pipe(['update-ref', '-m', `${APP_SLUG}: received`, '--stdin'], {
      input: commands(),
      allow: 'any',
      onOutput: byLine(line => void (line === 'prepare: ok' && ready())),
    });
    if (result.code === 0) return;
    await requireFree(session, refs);
    if (isDiskFull(result.stderr)) throw diskFull();
    throw new OrcError(/\.lock': File exists/.test(result.stderr) ? 'busy' : 'internal', `Git could not move the branch: ${reasonIn(result.stderr)}`);
  };

  return {
    packCommits: async (repo, options) => {
      const { heads, have, signal } = options;
      if (heads.length === 0) throw new OrcError('invalid', 'No commit to send');
      requireShas([...heads, ...have]);
      const session = await runner.openSafely(repo);
      await requireWhole(session);
      signal?.throwIfAborted();
      const { folder, remove } = await quarantine.hold(options.quarantine);
      try {
        return { ...(await makePack(session, folder, options)), remove };
      } catch (error) {
        await remove();
        throw readable(error);
      }
    },

    receiveCommits: async (repo, options) => {
      const { refs, base, signal, limits = RETURNED_LIMITS, keepFree = MIN_FREE_DISK_BYTES } = options;
      if (refs.length === 0) throw new OrcError('invalid', 'No ref for these commits');
      for (const { ref } of refs) if (!RECEIVABLE.test(ref)) throw new OrcError('invalid', `Commits can't arrive under this name: ${ref}`, { reason: 'ref' });
      if (new Set(refs.map(({ ref }) => folded(ref))).size < refs.length) throw new OrcError('invalid', 'One name for two commits', { reason: 'ref' });
      requireShas(refs.flatMap(({ head, expected }) => [head, ...(expected === null ? [] : [expected])]).concat(base ?? []));

      await quarantine.use(options.quarantine, async folder => {
        const session = await runner.openSafely(repo);
        await requireWhole(session);
        const real = await objectsOf(session);
        const objects = path.join(folder, 'objects');
        const here = piper(session, noGrafts(folder));
        // Only the pack, without the repository.
        const alone = piper(session, { ...noGrafts(folder), GIT_OBJECT_DIRECTORY: objects });
        const both = piper(session, { ...noGrafts(folder), GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted(real) });

        const file = path.join(objects, 'pack', 'incoming.pack');
        const { entries } = await spool(options.pack, file, limits, keepFree, signal);
        const id = await indexPack(both, file, limits, signal);
        const { all, trees } = await listObjects(alone, limits, signal);
        await checkNames(alone, trees, signal);

        // From here on in the queue of the repository: what is compared now must still be so when the refs move.
        await write(repo, async queued => {
          await requireFree(queued, refs);
          await checkContent(both, here, all, options);
          await moveRefs(queued, both, refs, async () => {
            signal?.throwIfAborted();
            if (entries > 0) await movePackIn(folder, file, id, real, keepFree);
          });
        });
      });
    },

    receivedHeads: async (repo, limit) => {
      const session = await runner.openSafely(repo);
      const { stdout } = await session.run(['for-each-ref', `--count=${Math.max(1, Math.floor(limit))}`, '--sort=-committerdate', '--format=%(objecttype) %(objectname)', RECEIVED_REFS, TASK_REFS]);
      return noRepeats([...stdout.matchAll(/^commit ([0-9a-f]+)\r?$/gm)].map(match => match[1]!));
    },

    makeCopy: async (folder, sample) => {
      requireShas([sample]);
      await mkdir(folder, { recursive: true });
      if ((await readdir(folder)).length > 0) throw new OrcError('conflict', `This folder is not empty: ${folder}`);
      // Without a template: the owner's may bring hooks. The branch never gets a commit, so none that is used is ever checked out here.
      await runner.run(folder, ['init', '--quiet', '--template=', `--object-format=${sample.length === 64 ? 'sha256' : 'sha1'}`, '--initial-branch=none'], {
        env: { GIT_CEILING_DIRECTORIES: path.dirname(folder) },
        timeoutMs: WRITE_TIMEOUT_MS,
      });
      // The files are the same as in the commit, whatever computer it came from.
      await runner.run(folder, ['config', '--local', 'core.autocrlf', 'false']);
    },

    notIn: async (repo, tips, shas) => {
      const missing = new Set(shas);
      requireShas([...tips]);
      if (missing.size === 0 || tips.length === 0) return missing;
      const session = await runner.openSafely(repo);
      await piper(session, {})(['rev-list', '--stdin'], { input: `${noRepeats(tips).join('\n')}\n`, onOutput: byLine(line => void missing.delete(line)) });
      return missing;
    },

    clearTransfers: quarantine.clear,
  };
};
