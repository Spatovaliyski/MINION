import { APP_NAME, OrcError, type Managed, type Platform, type Sha } from '@orc/contracts';
import { createRunner, failure } from './runner.ts';
import { configEnv, FIXED_CONFIG, FIXED_ENV } from './safety.ts';

export interface CommittedFile {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  /** The id of its content. */
  blob: string;
  /** Null when Git doesn't have the content, as in a partial clone. */
  size: number | null;
}

export interface BlobReader {
  /**
   * At most `maxBytes` + 1 bytes, so that the caller can tell when there is more. Null when the
   * repository doesn't have it. Several reads can wait at once. Rejects only when Git itself
   * failed, and then so does every later read.
   */
  read(blob: string, maxBytes: number): Promise<Uint8Array | null>;
  /** Ends the program. Reads that still wait are rejected. */
  close(): Promise<void>;
}

/**
 * Many files of one commit, for the project brain. Reads Git's own data and never the working
 * folder, so uncommitted text can't get in and nothing leads out of the repository.
 */
export interface CommittedFiles {
  /** In Git's order. Without links and submodules: neither has text of its own. */
  list(repo: string, sha: Sha): Promise<CommittedFile[]>;
  /** One Git process for any number of files. One for each would take minutes on Windows. */
  open(repo: string): Promise<BlobReader>;
  /**
   * Paths that `head` changed since it left `base`, both names of a rename. Null when a commit is
   * gone or they share no history.
   */
  changed(repo: string, base: Sha, head: Sha): Promise<string[] | null>;
}

export interface CommittedFilesOptions {
  platform: Pick<Platform, 'exec' | 'findProgram' | 'minimalEnv' | 'spawn'>;
  gitPath?: () => string | null;
  /** How long Git may say nothing while a read waits. */
  silenceMs?: number;
}

const OBJECT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REGULAR_FILE = /^100\d{3} blob ([0-9a-f]+) +(\d+|\S+)$/;
/** It ends by itself when its input is closed. */
const CLOSE_MS = 5_000;

const requireObject = (...ids: string[]) => {
  for (const id of ids) if (!OBJECT.test(id)) throw new OrcError('invalid', `Not a full object id: ${id}`);
};

/** Speaks to `git cat-file --batch`, which answers in the order it was asked. */
const createReader = (program: Managed, silenceMs: number): BlobReader => {
  const waiting: { maxBytes: number; resolve(bytes: Uint8Array | null): void; reject(error: Error): void }[] = [];
  let header = '';
  /** `left` counts the line break after the content as well. */
  let body: { pieces: Uint8Array[]; room: number; left: number } | null = null;
  let over: Error | null = null;
  let timer: NodeJS.Timeout | undefined;

  const end = (error: Error) => {
    if (over) return;
    over = error;
    clearTimeout(timer);
    for (const { reject } of waiting.splice(0)) reject(error);
  };
  const watch = () => {
    clearTimeout(timer);
    if (waiting.length === 0) return;
    timer = setTimeout(() => {
      end(new OrcError('unavailable', 'Git took too long: git cat-file'));
      void program.kill().catch(() => {});
    }, silenceMs);
  };
  const answer = (bytes: Uint8Array | null) => waiting.shift()?.resolve(bytes);

  program.onStderr(() => {});
  program.onStdout(chunk => {
    const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let at = 0;
    while (at < data.length && !over) {
      if (body) {
        const piece = data.subarray(at, at + body.left);
        at += piece.length;
        body.left -= piece.length;
        if (body.room > 0) body.pieces.push(piece.subarray(0, body.room));
        body.room -= piece.length;
        if (body.left > 0) continue;
        answer(Buffer.concat(body.pieces));
        body = null;
        continue;
      }
      const lineEnd = data.indexOf(10, at);
      header += data.toString('latin1', at, lineEnd < 0 ? data.length : lineEnd);
      if (lineEnd < 0) break;
      at = lineEnd + 1;
      const size = /^[0-9a-f]+ [a-z]+ (\d+)$/.exec(header)?.[1];
      if (size !== undefined) body = { pieces: [], left: Number(size) + 1, room: Math.min(Number(size), (waiting[0]?.maxBytes ?? 0) + 1) };
      else if (header.endsWith(' missing')) answer(null);
      else end(new OrcError('internal', 'Git gave an answer that makes no sense: git cat-file'));
      header = '';
    }
    if (!over) watch();
  });
  void program.exit.then(({ code, error }) => end(new OrcError('unavailable', `Git ended while files were being read: ${error ?? `exit code ${code}`}`)));

  return {
    read: (blob, maxBytes) =>
      new Promise((resolve, reject) => {
        requireObject(blob);
        if (over) return reject(over);
        waiting.push({ maxBytes, resolve, reject });
        program.stdin.write(`${blob}\n`);
        if (waiting.length === 1) watch();
      }),
    close: async () => {
      end(new OrcError('unavailable', 'Reading was stopped'));
      program.stdin.end();
      let late: NodeJS.Timeout | undefined;
      const isLate = new Promise<true>(resolve => {
        late = setTimeout(() => resolve(true), CLOSE_MS);
      });
      if ((await Promise.race([program.exit, isLate])) === true) await program.kill();
      clearTimeout(late);
    },
  };
};

export const createCommittedFiles = ({ platform, gitPath, silenceMs = 60_000 }: CommittedFilesOptions): CommittedFiles => {
  // The identity is never used, because nothing here writes.
  const runner = createRunner({ platform, identity: { name: APP_NAME, email: '' }, ...(gitPath ? { gitPath } : {}) });

  return {
    list: async (repo, sha) => {
      requireObject(sha);
      const { stdout } = await runner.run(repo, ['ls-tree', '-r', '-l', '-z', '--full-tree', sha]);
      const files: CommittedFile[] = [];
      for (const line of stdout.split('\0')) {
        const tab = line.indexOf('\t');
        const [, blob, size] = REGULAR_FILE.exec(line.slice(0, tab)) ?? [];
        if (blob !== undefined) files.push({ path: line.slice(tab + 1), blob, size: /^\d+$/.test(size!) ? Number(size) : null });
      }
      return files;
    },

    open: async repo => {
      const git = await platform.findProgram('git', gitPath?.() ?? null);
      if (!git) throw new OrcError('unavailable', 'Git is not installed');
      const env = platform.minimalEnv({ ...FIXED_ENV, ...configEnv(FIXED_CONFIG) });
      return createReader(platform.spawn(git.path, ['cat-file', '--batch'], { cwd: repo, env, owner: null }), silenceMs);
    },

    changed: async (repo, base, head) => {
      requireObject(base, head);
      const result = await runner.run(repo, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--merge-base', base, head], { allow: 'any' });
      if (result.code === 0) return result.stdout.split('\0').filter(name => name !== '');
      if (/no merge base|bad object|unable to parse|Could not read|Not a valid|unknown revision/i.test(result.stderr)) return null;
      throw failure('compare two commits', result);
    },
  };
};
