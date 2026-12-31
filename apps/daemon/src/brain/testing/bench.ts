/** For tests: a real database and real repositories, without the rest of the daemon. */
import { mkdtempSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrainStatus, GitPort, Id, Ms, ProjectView, Sha, Store } from '@orc/contracts';
import { openStore } from '@orc/db';
import { createCommittedFiles, createGit, type CommittedFiles } from '@orc/git';
import { emitProject } from '../../emit.ts';
import { testPlatform, waitFor } from '../../testing/bench.ts';
import { runGit } from '../../testing/git.ts';
import { createBrain, type Brain } from '../brain.ts';

/** Null deletes the file. */
export type Change = Record<string, string | null | { link: string }>;

export interface BrainBench {
  store: Store;
  brain: Brain;
  /** Blobs that were read from Git, by id. */
  reads: string[];
  /** How often Git was asked where a branch is. */
  heads(): number;
  now: Ms;
  dir: string;
  git(repo: string, ...args: string[]): Promise<string>;
  /** Makes a commit without a working folder. `from: null` starts a new history, and moves the branch by force. */
  commit(repo: string, changes: Change, options?: { branch?: string; from?: Sha | null }): Promise<Sha>;
  /** Makes a repository with these files and adds it. */
  add(name: string, files: Change): Promise<ProjectView>;
  /** Adds a repository that is there, or one that was removed. */
  addAgain(rootPath: string): ProjectView;
  remove(id: Id): void;
  status(id: Id): BrainStatus;
  /** Waits for a run on this commit to end. */
  indexed(id: Id, sha: Sha): Promise<BrainStatus>;
  /** The states in the order they were reported. */
  states(id: Id): string[];
  /** Another brain on the same database, as after a restart. */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export interface BenchOptions {
  /** Stands between the brain and Git. */
  committed?: (real: CommittedFiles) => CommittedFiles;
  store?: (real: Store) => Store;
  log?: (level: string, message: string, data?: unknown) => void;
}

export const createBench = async (options: BenchOptions = {}): Promise<BrainBench> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orc-brain-'));
  const real = testPlatform(path.join(dir, 'data'));
  // Nothing of this computer's own Git settings applies.
  const platform = { ...real, minimalEnv: (extra?: Record<string, string>) => real.minimalEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...extra }) };
  const opened = openStore(path.join(dir, 'test.db'));
  const store = options.store?.(opened) ?? opened;
  const port = createGit({ platform });
  let heads = 0;
  const git: GitPort = { ...port, head: (...args) => (heads++, port.head(...args)) };
  const files = createCommittedFiles({ platform });
  const reads: string[] = [];
  const counted: CommittedFiles = {
    ...files,
    open: async repo => {
      const reader = await files.open(repo);
      return { ...reader, read: (blob, max) => (reads.push(blob), reader.read(blob, max)) };
    },
  };
  const committed = options.committed?.(counted) ?? counted;
  let ids = 0;
  const core = {
    store,
    platform,
    clock: () => bench.now,
    newId: () => crypto.randomUUID(),
    log: options.log ?? (() => {}),
    dataDir: dir,
  };
  const start = () => {
    bench.brain = createBrain(core, git, committed);
    bench.brain.start();
  };

  const commit: BrainBench['commit'] = async (repo, changes, { branch = 'main', from } = {}) => {
    const ref = `refs/heads/${branch}`;
    const parent = from !== undefined ? from : await runGit(platform, repo, 'rev-parse', '--verify', ref).catch(() => null);
    const parts = [`commit ${ref}\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata 6\nchange\n`, ...(parent ? [`from ${parent}\n`] : [])];
    for (const [name, change] of Object.entries(changes)) {
      if (change === null) parts.push(`D ${name}\n`);
      else {
        const text = typeof change === 'string' ? change : change.link;
        parts.push(`M ${typeof change === 'string' ? '100644' : '120000'} inline ${name}\ndata ${Buffer.byteLength(text)}\n${text}\n`);
      }
    }
    // Without a parent it would keep the old one, unless the branch is begun anew.
    const input = `${from === null ? `reset ${ref}\n\n` : ''}${parts.join('')}\n`;
    const program = await platform.findProgram('git');
    const result = await platform.exec(program!.path, ['fast-import', '--quiet', '--force'], { cwd: repo, env: platform.minimalEnv(), timeoutMs: 60_000, input });
    if (result.code !== 0) throw new Error(result.stderr);
    return runGit(platform, repo, 'rev-parse', ref);
  };

  const status = (id: Id) => store.read.brainStatus(id);
  const bench: BrainBench = {
    store,
    brain: undefined as never,
    reads,
    heads: () => heads,
    now: Date.UTC(2026, 11, 29, 12),
    dir,
    git: (repo, ...args) => runGit(platform, repo, ...args),
    commit,
    add: async (name, given) => {
      const repo = path.join(dir, name);
      await mkdir(repo, { recursive: true });
      await runGit(platform, repo, 'init', '--quiet', '-b', 'main');
      await commit(repo, given);
      return bench.addAgain(repo);
    },
    addAgain: rootPath =>
      store.tx(w => {
        const config = { found: false, gates: [], hash: null, error: null };
        const id = w.createProject({ id: `p${++ids}`, name: path.basename(rootPath), rootPath, baseBranch: 'main', config, createdAt: bench.now });
        emitProject(w, id, bench.now, 'project.created');
        return w.projectView(id)!;
      }),
    remove: id =>
      store.tx(w => {
        w.archiveProject(id, bench.now);
        w.emit({ type: 'project.removed', payload: { projectId: id }, projectId: id, at: bench.now });
      }),
    status,
    indexed: (id, sha) => waitFor(`the index of ${id}`, () => (status(id).state !== 'indexing' && status(id).sha === sha ? status(id) : null), 60_000),
    states: id => store.read.events(0, 100_000).flatMap(event => (event.type === 'brain.updated' && event.projectId === id ? [event.payload.status.state] : [])),
    restart: async () => {
      await bench.brain.stop();
      start();
    },
    stop: async () => {
      await bench.brain.stop();
      opened.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
  start();
  return bench;
};
