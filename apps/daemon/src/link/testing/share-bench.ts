/** Projects that go from one daemon to another, with a job on both sides as if it had been offered and accepted. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Id, JobKind, LinkMessage, Sha } from '@orc/contracts';
import { worktreeDir } from '@orc/git';
import { shortName } from '../copies.ts';
import type { JobRef } from '../jobs.ts';
import type { Link, LinkOptions } from '../link.ts';
import { eventually, pair, startComputer, type Computer, type Raw } from './link-bench.ts';

/** Git with nothing of the developer's own settings. */
export const gitIn = (cwd: string, args: string[], input?: string | Buffer): string => gitBytes(cwd, args, input).toString().trim();
export const gitBytes = (cwd: string, args: string[], input: string | Buffer = ''): Buffer =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
    stdio: ['pipe', 'pipe', 'pipe'],
    input,
    maxBuffer: 1024 ** 3,
  });
export const write = (folder: string, files: Record<string, string | Buffer>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  }
};
export const commitIn = (folder: string, files: Record<string, string | Buffer>, message = 'work'): Sha => {
  write(folder, files);
  gitIn(folder, ['add', '-A']);
  gitIn(folder, ['commit', '-q', '--allow-empty', '-m', message]);
  return gitIn(folder, ['rev-parse', 'HEAD']);
};
/** All that Git has in a repository, to see that nothing changed. */
export const everythingIn = (repo: string) => ({
  refs: gitIn(repo, ['for-each-ref']),
  objects: gitIn(repo, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']),
});

export interface Sharer extends Computer {
  link(): Link;
}
export const startSharer = async (name: string, options: LinkOptions = {}): Promise<Sharer> => {
  let link: Link;
  const computer = await startComputer(name, { ...options, transfer: { keepFree: 0, graceMs: 20_000, ...options.transfer }, onCreated: made => void (link = made) });
  return Object.assign(computer, { link: () => link });
};

/** With a commit, and the kind of settings that must never reach another computer. */
export const newProject = async (main: Computer, files: Record<string, string | Buffer> = {}, name = 'repo') => {
  const root = path.join(path.dirname(main.dataDir), name);
  mkdirSync(root);
  gitIn(root, ['init', '-q', '-b', 'main']);
  const base = commitIn(root, { 'README.md': '# Test\n', ...files }, 'first');
  const { id } = await main.browser.call('addProject', { body: { rootPath: root } });
  return { id, root, base };
};
export type TestProject = Awaited<ReturnType<typeof newProject>>;

export const share = async (main: Computer, helpers: readonly { id: Id; ignored?: boolean }[], projectId: Id) =>
  main.browser.call('setProjectMachines', { params: { id: projectId }, body: { helpers: helpers.map(({ id, ignored = false }) => ({ machineId: id, sendIgnoredFiles: ignored })), helperGates: null } });
export const copyOf = (helper: Computer, main: Id, projectId: Id) => helper.app.store.read.projectCopies(main).find(copy => copy.projectId === projectId) ?? null;
export const shareWith = async (main: Computer, helper: Computer, projectId: Id, ignored = false): Promise<void> => {
  await share(main, [{ id: await helper.id(), ignored }], projectId);
  const id = await main.id();
  await eventually('the helper to know the project', async () => copyOf(helper, id, projectId));
};

const SETUP = JSON.stringify({ setup: 'node setup.cjs', gates: [] });
/** With a setup command that says it has run. */
export const SETUP_FILES = { 'minion.json': SETUP, 'setup.cjs': "require('node:fs').writeFileSync('installed.txt', 'here');", '.gitignore': 'installed.txt\n.env\n' };
/** A PC that shares a project with a Mac. */
export const startTwo = async (files: Record<string, string> = SETUP_FILES, ignored = false) => {
  const [pc, mac] = await Promise.all([startSharer('PC'), startSharer('Mac')]);
  await pair(pc, mac);
  const project = await newProject(pc, files);
  await shareWith(pc, mac, project.id, ignored);
  return { pc, mac, project, place: placeIn(mac, await pc.id(), project.id), pcId: await pc.id(), macId: await mac.id() };
};

let made = 0;
/** A task that is running on a helper. */
export const newTask = (main: Computer, projectId: Id, machineId: Id, kind: JobKind = 'change'): Id => {
  const { store } = main.app;
  const id = `t${++made}`;
  const role = store.read.roles(projectId).find(({ access }) => access === 'write')!.name;
  store.tx(w => {
    w.createTask({ id, projectId, role, title: 'Some work', brief: 'b', acceptance: 'a', createdAt: Date.now(), ...(kind === 'report' && { kind }) });
    const { state, correctivePasses, conflicts, errorCount, nudges, interruptions, mergeRecorded } = w.task(id)!;
    w.applyTransition(id, state, { state: 'running', correctivePasses, conflicts, errorCount, nudges, interruptions, mergeRecorded }, Date.now());
    w.updateTask(id, { machineId, runEpoch: w.task(id)!.runEpoch + 1 }, Date.now());
  });
  return id;
};
/** One more turn of it, as its record looks on the main. */
export const newJob = (main: Computer, machineId: Id, taskId: Id, kind: JobKind = 'change'): JobRef => {
  const { store } = main.app;
  const { projectId, runEpoch } = store.read.task(taskId)!;
  const jobId = `job-${++made}`;
  store.tx(w => w.createRemoteJob({ machineId, id: jobId, direction: 'out', projectId, taskId, kind, epoch: runEpoch, createdAt: Date.now() }));
  return { machineId, jobId };
};
/** And on the helper. */
export const acceptJob = async (main: Computer, helper: Computer, { machineId, jobId }: JobRef): Promise<JobRef> => {
  const job = main.app.store.read.remoteJob(machineId, jobId)!;
  const from = await main.id();
  helper.app.store.tx(w => w.createRemoteJob({ machineId: from, id: jobId, direction: 'in', projectId: job.projectId, taskId: job.kind === 'check' ? null : job.taskId, kind: job.kind, epoch: job.epoch, createdAt: Date.now() }));
  return { machineId: from, jobId };
};
export const endJob = (computer: Sharer, { machineId, jobId }: JobRef): void => {
  computer.app.store.tx(w => w.endRemoteJob(machineId, jobId, 'done', Date.now()));
  computer.link().jobs.look();
};
/** A task with its first job on both sides. */
export const giveTask = async (main: Sharer, helper: Sharer, projectId: Id, kind: JobKind = 'change') => {
  const machineId = await helper.id();
  const taskId = newTask(main, projectId, machineId, kind);
  const ref = newJob(main, machineId, taskId, kind);
  return { taskId, ref, there: await acceptJob(main, helper, ref) };
};

/** Where a helper keeps the project of a main. */
export const placeIn = (helper: Computer, main: Id, projectId: Id) => {
  const root = path.join(helper.dataDir, 'link', main, shortName(projectId));
  return { root, repo: path.join(root, 'repo'), folder: (taskId: Id) => worktreeDir(path.join(root, 'work'), taskId) };
};
/** Of transfers that are over nothing may be left, on either side. */
export const quarantined = ({ dataDir }: Computer): string[] => {
  const link = path.join(dataDir, 'link');
  if (!existsSync(link)) return [];
  return readdirSync(link).flatMap(id => {
    const folder = path.join(link, id, 'quarantine');
    return existsSync(folder) ? readdirSync(folder) : [];
  });
};
export const textIn = (folder: string, name: string): string => readFileSync(path.join(folder, name), 'utf8');

/** One side of a job that says whatever it likes. */
export const speaker = (raw: Raw, jobId: string, epoch: number) => {
  let seq = 0;
  const say = (t: string, body: object = {}, bytes?: Uint8Array) => raw.say({ t, jobId, epoch, seq: ++seq, ...body }, bytes);
  return {
    say,
    /** A whole pack, in the right order and with the right sum unless told otherwise. */
    pack: (head: Sha, data: Buffer, end: object = {}) => {
      say('pack.begin', { head });
      for (let at = 0; at < data.length; at += 200_000) {
        const piece = data.subarray(at, at + 200_000);
        say('pack.chunk', { bytes: piece.length, isLast: at + 200_000 >= data.length }, piece);
      }
      say('pack.end', { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), ...end });
    },
  };
};
export const errorsOf = (raw: Raw) => raw.heard.flatMap(message => (message.t === 'error' ? [message.code] : []));
export const count = (raw: Raw, name: LinkMessage['t']) => raw.heard.filter(({ t }) => t === name).length;
