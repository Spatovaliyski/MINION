/** Checks and merges with a real database, real Git and real commands. Only the agents are missing: a test acts in their place. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGates, type Gates } from '@orc/gates';
import { createCommittedFiles, createGit, taskBranch, worktreeDir, type Git } from '@orc/git';
import { APP_SLUG, CONFIG_FILE, REVIEWER_ROLE, taskAddress, type EventType, type Id, type MachineLimits, type MergePolicy, type Ms, type Platform, type Sha, type Store, type StoredEvent, type TaskRecord, type TaskState } from '@orc/contracts';
import { openStore } from '@orc/db';
import type { Core } from '../../core.ts';
import { describeError } from '../../log.ts';
import { createConfigReader } from '../../projects/projectConfig.ts';
import { recover } from '../../recovery.ts';
import { hasUnread, step } from '../../tasks/steps.ts';
import { makeRepo, testPlatform } from '../../testing/bench.ts';
import { runGit } from '../../testing/git.ts';
import { createApprovals } from '../../turns/approvals.ts';
import { createPushing, type Pushing } from '../../pushing/pushing.ts';
import type { Timing } from '../jobs.ts';
import { createMerging, type Merging } from '../merging.ts';

export const PROJECT = 'project-1';

/** Fails while broken.txt exists anywhere, or while a.txt and b.txt exist together. */
const TEST_SCRIPT = `const fs = require('fs');
if (fs.existsSync('broken.txt')) { console.error('broken.txt must not exist'); process.exit(1); }
if (fs.existsSync('a.txt') && fs.existsSync('b.txt')) { console.error('a and b do not work together'); process.exit(1); }
console.log('all good');
`;
export const GATE = { name: 'test', run: 'node check.cjs' };
export const configOf = (config: Record<string, unknown> = {}): string => JSON.stringify({ gates: [GATE], ...config });
/** A project with one gate that really tests something. */
export const FILES: Record<string, string> = { 'README.md': '# Test\n', 'check.cjs': TEST_SCRIPT, [CONFIG_FILE]: configOf(), '.gitignore': 'node_modules/\n*.log\n' };

export interface MergingRun {
  store: Store;
  git: Git;
  merging: Merging;
  pushing: Pushing;
  /** Everything the log got. */
  logged: unknown[];
  /** As the app starts: first what the last run left is put right. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface RunOptions {
  platform?: Platform;
  limits?: () => MachineLimits;
  clock?: () => Ms;
  wrapStore?: (store: Store) => Store;
  /** For tests that look at or replace single Git calls. */
  wrapGit?: (git: Git) => Git;
  wrapGates?: (gates: Gates) => Gates;
  timing?: Partial<Timing>;
}

const plenty: MachineLimits = { leadSlots: 2, workerSlots: 3, resourceBlock: null };

/** The parts as app.ts puts them together, on an existing data folder. */
export const openMerging = (dir: string, { platform = testPlatform(path.join(dir, 'data')), limits = () => plenty, clock = Date.now, wrapStore = store => store, wrapGit = git => git, wrapGates = gates => gates, timing = {} }: RunOptions = {}): MergingRun => {
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const store = wrapStore(openStore(path.join(dataDir, `${APP_SLUG}.db`), { onSubscriberError: error => console.error(describeError(error)) }));
  const logged: unknown[] = [];
  const log: Core['log'] = (level, message, data) => {
    logged.push([level, message, data]);
    if (level === 'error') console.error(message, data);
  };
  const core: Core = { store, platform, clock, newId: () => crypto.randomUUID(), log, dataDir };
  const forget = platform.onProcess(change => store.tx(w => (change.change === 'started' ? w.saveProcess(change) : w.deleteProcess(change.ref))));
  const git = wrapGit(createGit({ platform }));
  const gates = wrapGates(createGates({ platform, lockPath: path.join(dir, 'exclusive.lock') }));
  const committed = createCommittedFiles({ platform });
  const merging = createMerging({ core, git, committed, gates, readConfig: createConfigReader(git, gates), limits, timing });
  const pushing = createPushing(core, git);
  return {
    store,
    git,
    merging,
    pushing,
    logged,
    start: async () => {
      await recover(core, createApprovals(core));
      pushing.start();
      merging.start();
    },
    stop: async () => {
      await merging.stop();
      await pushing.stop();
      forget();
      store.close();
    },
  };
};

export interface SubmitInput {
  title?: string;
  priority?: number;
  /** Path to text; null deletes the file. */
  files?: Record<string, string | null>;
  /** Written after the commit: what a worker leaves in its folder that Git doesn't know. */
  leaves?: Record<string, string>;
  projectId?: Id;
}

export interface MergeBench extends MergingRun {
  dir: string;
  repo: string;
  platform: Platform;
  task(id: Id): TaskRecord;
  /** A task whose worker has done its work: committed on its branch, submitted and waiting for the checks. */
  submit(input: SubmitInput): Promise<Id>;
  /** The same worker again, after a correction. Reads what the owner wrote and commits what is in the folder, as in every turn. */
  resubmit(id: Id, files?: Record<string, string | null>): Promise<void>;
  inState(id: Id, ...states: TaskState[]): Promise<TaskRecord>;
  until<T>(what: string, read: () => T | null | undefined | false, ms?: number): Promise<T>;
  approve(id: Id): void;
  repoGit(...args: string[]): Promise<string>;
  /** The owner commits in their own checkout. */
  commit(files: Record<string, string>, repo?: string): Promise<Sha>;
  base(): Promise<Sha>;
  /** A file on the base branch, or null. */
  onBase(file: string): Promise<string | null>;
  policy(policy: MergePolicy): void;
  events<K extends EventType>(type: K): StoredEvent<K>[];
  /** Everything that the app told this agent. */
  messages(recipient: 'lead' | `task:${string}`): string[];
  /** What the reviewer was asked, who reads each change in place of the Manager. Nobody answers it here. */
  asked(): string[];
  addProject(id: Id, files?: Record<string, string>): Promise<string>;
  /** Stops everything and starts again on the same data. */
  reopen(options?: RunOptions): Promise<void>;
  /** Ends the app. What another process does with its data comes next. */
  close(): Promise<void>;
  dispose(): Promise<void>;
}

const writeFiles = (dir: string, files: Record<string, string | null>): string[] => {
  const removed: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    if (text === null) removed.push(name);
    else {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
  }
  return removed;
};

/** The app follows the Git settings of this computer and `runGit` doesn't, so what both must agree on is set in the repository. */
const makeSameRepo = async (platform: Platform, folder: string, files: Record<string, string>): Promise<void> => {
  await makeRepo(platform, folder, files);
  await runGit(platform, folder, 'config', 'core.autocrlf', 'false');
};

export const createProjectRow = (store: Store, id: Id, rootPath: string, policy: MergePolicy): void =>
  store.tx(w => {
    w.createProject({ id, name: id, rootPath, baseBranch: 'main', mergePolicy: policy, config: { found: false, gates: [], hash: null, error: null }, createdAt: Date.now() });
    w.saveRole(id, 'backend', { title: 'Backend', access: 'write', instructions: '', bindings: [] });
  });

const toldTo = (bench: Pick<MergeBench, 'events'>, recipient: string): string[] =>
  bench.events('message.created').map(event => event.payload.message).filter(message => message.recipient === recipient).map(({ body }) => body);

export const startMergeBench = async (files: Record<string, string> = FILES, options: RunOptions & { policy?: MergePolicy; idle?: boolean } = {}): Promise<MergeBench> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orc-merge-'));
  const repo = path.join(dir, 'repo');
  const platform = options.platform ?? testPlatform(path.join(dir, 'data'));
  await makeSameRepo(platform, repo, files);

  const bench = { dir, repo, platform } as MergeBench;
  let isOpen = false;
  const open = (next: RunOptions): void => {
    Object.assign(bench, openMerging(dir, { platform, ...next }));
    isOpen = true;
  };
  open(options);
  createProjectRow(bench.store, PROJECT, repo, options.policy ?? 'auto');
  if (!options.idle) await bench.start();
  const close = async (): Promise<void> => {
    if (!isOpen) return;
    isOpen = false;
    await bench.stop();
  };
  let made = 0;

  const submitted = async (id: Id, headSha: Sha | null): Promise<void> => {
    const at = Date.now();
    bench.store.tx(w => {
      if (w.task(id)?.state === 'ready') step(w, id, { t: 'dispatched' }, at);
      step(w, id, { t: 'submitted' }, at, { patch: { headSha } });
    });
    await bench.merging.check(id);
  };
  /** A turn that reads what the owner wrote to the worker, if anything. Nothing is reviewed before that. */
  const readMessages = (id: Id): void =>
    bench.store.tx(w => {
      const task = w.task(id)!;
      if (!hasUnread(w, task)) return;
      const { projectId } = task;
      const messageIds = w.pendingMessages(projectId, taskAddress(id)).map(message => message.id);
      const [sessionId, turnId, at] = [crypto.randomUUID(), crypto.randomUUID(), Date.now()];
      if (!w.account('acc-1')) w.createAccount({ id: 'acc-1', alias: 'Claude', provider: 'claude', auth: 'subscription', homeDir: dir, sandbox: 'ready', createdAt: at });
      w.createSession({ id: sessionId, projectId, taskId: id, role: 'backend', accountId: 'acc-1', title: 'A task', createdAt: at });
      w.startTurn({ id: turnId, sessionId, prompt: 'x', startedAt: at, messageIds });
      w.endTurn(turnId, { outcome: 'ok', at });
    });

  return Object.assign(bench, {
    task: (id: Id) => bench.store.read.task(id) as TaskRecord,
    submit: async ({ title = 'A task', priority = 0, files: changes = {}, leaves = {}, projectId = PROJECT }: SubmitInput) => {
      const id = `t${++made}-${crypto.randomUUID().slice(0, 8)}`;
      const { rootPath } = bench.store.read.project(projectId)!;
      const base = await bench.git.head(rootPath, 'main');
      const worktree = worktreeDir(path.join(dir, 'data', 'worktrees'), id);
      const branch = taskBranch(id, title);
      await bench.git.addWorktree(rootPath, worktree, branch, base);
      for (const name of writeFiles(worktree, changes)) await rm(path.join(worktree, name));
      const headSha = await bench.git.commitAll(worktree, title, branch);
      writeFiles(worktree, leaves);
      bench.store.tx(w => {
        const at = Date.now();
        w.createTask({ id, projectId, role: 'backend', title, brief: 'Do it', acceptance: 'Done', priority, createdAt: at });
        w.updateTask(id, { worktree, branch, baseSha: base, submission: { turnId: 'turn-1', summary: 'I tested everything' } }, at);
      });
      await submitted(id, headSha);
      return id;
    },
    resubmit: async (id: Id, changes: Record<string, string | null> = {}) => {
      const { worktree, branch } = bench.task(id);
      readMessages(id);
      for (const name of writeFiles(worktree!, changes)) await rm(path.join(worktree!, name));
      await bench.git.commitAll(worktree!, 'Corrected', branch!);
      const headSha = await bench.git.head(worktree!);
      await submitted(id, headSha === bench.task(id).baseSha ? null : headSha);
    },
    until: async <T>(what: string, look: () => T | null | undefined | false, ms = 90_000): Promise<T> => {
      const end = Date.now() + ms;
      for (;;) {
        const found = look();
        if (found) return found;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. Tasks: ${JSON.stringify(bench.store.read.tasks({}).map(({ title, state, lastError }) => [title, state, lastError]))}`);
        await sleep(15);
      }
    },
    inState: (id: Id, ...states: TaskState[]) => bench.until(`${id} in ${states.join(' or ')}`, () => states.includes(bench.task(id).state) && bench.task(id)),
    approve: (id: Id) => bench.store.tx(w => bench.merging.review.approve(w, id, w.task(id)!.headSha!, Date.now())),
    repoGit: (...args: string[]) => runGit(platform, repo, ...args),
    commit: async (changes: Record<string, string>, where = repo) => {
      writeFiles(where, changes);
      await runGit(platform, where, 'add', '--all');
      await runGit(platform, where, 'commit', '--quiet', '-m', 'By the owner');
      return runGit(platform, where, 'rev-parse', 'HEAD');
    },
    base: () => runGit(platform, repo, 'rev-parse', 'main'),
    onBase: async (file: string) => bench.git.readFileAt(repo, await bench.git.head(repo, 'main'), file),
    policy: (mergePolicy: MergePolicy) => bench.store.tx(w => w.updateProject(PROJECT, { mergePolicy })),
    events: <K extends EventType>(type: K) => bench.store.read.events(0, 100_000).filter(event => event.type === type) as StoredEvent<K>[],
    messages: recipient => toldTo(bench, recipient),
    asked: () => toldTo(bench, `role:${REVIEWER_ROLE}`),
    addProject: async (id: Id, content = files) => {
      const root = path.join(dir, id);
      await makeSameRepo(platform, root, content);
      createProjectRow(bench.store, id, root, options.policy ?? 'auto');
      return root;
    },
    reopen: async (next: RunOptions = {}) => {
      await close();
      open(next);
      await bench.start();
    },
    close,
    dispose: async () => {
      await close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  } satisfies Partial<MergeBench>);
};

/** A linked computer. Nothing is connected: a test acts in its place. */
export const pairMac = ({ store }: Pick<MergeBench, 'store'>): void =>
  store.tx(w => {
    if (!w.machine('mac')) w.pairMachine({ id: 'mac', name: 'Mac', pin: 'pin', publicKey: 'key', addresses: [], system: 'macos', version: '1', pairedAt: Date.now() });
  });

/** Check worktrees that are still on disk or known to Git. */
export const leftCheckFolders = async (bench: MergeBench): Promise<string[]> => {
  const notes = path.join(bench.dir, 'data', 'checks');
  const listed = (await bench.repoGit('worktree', 'list', '--porcelain')).split(/\n\n+/).filter(entry => /^detached$/m.test(entry));
  return [...listed, ...(existsSync(notes) ? readdirSync(notes) : [])];
};

export const readIn = (dir: string, file: string): string => readFileSync(path.join(dir, file), 'utf8');
