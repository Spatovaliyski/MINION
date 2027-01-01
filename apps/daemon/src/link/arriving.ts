import { copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir, statfs } from 'node:fs/promises';
import path from 'node:path';
import {
  checkPicture,
  HANDOVER_MAX_ROWS_BYTES,
  handoverRowSchema,
  LINK_MAX_PACK_BYTES,
  linkMessage,
  MAX_PICTURE_BYTES,
  MIN_FREE_DISK_BYTES,
  OrcError,
  type Arrival,
  type HandoverProblem,
  type HandoverRecord,
  type HandoverRow,
  type Id,
  type LinkMessage,
  type ProjectConfigSummary,
  type Reader,
  type Sha,
  type Writer,
} from '@orc/contracts';
import { createRowCheck, type CheckedRows } from '@orc/core';
import { PROJECT_LIMITS, receivedRef, taskBranch, taskRef, type Git, type ReceivedRef } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, emitRoles, need } from '../emit.ts';
import { describeError } from '../log.ts';
import { logPathOf } from '../merging/logs.ts';
import { APP_FOLDER, holds, holdsApp, isPrivate } from '../projects/ownFolder.ts';
import { summaryOf, type ConfigReader } from '../projects/projectConfig.ts';
import { QUARANTINE } from './copies.ts';
import type { Steps } from './departing.ts';
import { accountKeyOf } from './lending.ts';
import type { ProvenRelease } from './releases.ts';
import type { Sessions } from './sessions.ts';
import { createDigest, createFile, linesOf, stagingOf, type Manifest, type Part, type Staging } from './staging.ts';

const MAX_HAVE = 2000;
const MAX_BRANCHES_ASKED = 50;
/** Of one gate. Logs here end at 20 MB. */
const MAX_LOG_BYTES = 32 * 1024 ** 2;
/** Pictures and logs together. */
const MAX_FILES_BYTES = 8 * 1024 ** 3;
const MAX_FILES = 100_000;
const BASE = receivedRef('base');
/** What this app makes itself. It becomes the name of a file. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ORDER: readonly Part['kind'][] = ['commits', 'rows', 'picture', 'log'];
const LIMITS: Record<Part['kind'], number> = { commits: LINK_MAX_PACK_BYTES, rows: HANDOVER_MAX_ROWS_BYTES, picture: MAX_PICTURE_BYTES, log: MAX_LOG_BYTES };

/** Something that came doesn't fit, so nothing of it is used. */
const wrong = (why: string): OrcError => new OrcError('invalid', why, { problem: 'data' satisfies HandoverProblem });
const wrongFolder = (why: string): OrcError => new OrcError('rule_broken', why, { problem: 'folder' satisfies HandoverProblem });

const problemOf = (error: unknown): HandoverProblem => {
  const { problem, reason } = (error instanceof OrcError ? (error.details as { problem?: HandoverProblem; reason?: string } | undefined) : undefined) ?? {};
  if (problem !== undefined) return problem;
  if (reason === 'disk') return 'disk';
  if (reason === 'moved' || reason === 'checked_out' || reason === 'ref' || reason === 'shallow') return 'folder';
  // Refused by the check of the rows, whose reason is in the log.
  return reason === undefined && !(error instanceof OrcError && error.code === 'invalid') ? 'failed' : 'data';
};

/** Thrown to take back what was only tried. */
const TRIED = Symbol('tried');

interface Incoming {
  staging: Staging;
  manifest: Manifest;
  digest: ReturnType<typeof createDigest>;
  seq: number;
  bytes: number;
  files: number;
  /** The one that is being written. */
  current: { key: string; kind: Part['kind']; file: ReturnType<typeof createFile>; bytes: number } | null;
  order: number;
  seen: Set<string>;
}

export interface ArrivingParts {
  core: Core;
  git: Git;
  readConfig: ConfigReader;
  sessions: Pick<Sessions, 'send' | 'state'>;
  steps: Steps;
  /** For everything of other computers. */
  folder: string;
  keepFree?: number;
  /** Where this very program runs from. */
  appFolder?: string;
  /** Of the owner: where their home folder is, with the hidden folders of other programs in it. */
  home?: string;
}

/**
 * The side that gets a project. Until the release comes, all that arrives lies in a folder of its own and in the folder the owner chose, and no
 * row of it is in the database. The other computer may be in the wrong hands, so everything is checked before this one says that it has it.
 */
export interface Arriving {
  /** The folder as it will be used, and the commits that are in it already. Throws when it can't be used. */
  checkFolder(handover: HandoverRecord, rootPath: string): Promise<{ root: string; have: Sha[] }>;
  begin(id: Id, message: LinkMessage<'handover.begin'>): void;
  chunk(id: Id, message: LinkMessage<'handover.chunk'>, bytes: Buffer): void;
  end(id: Id, digest: string): void;
  /** The old main has given it up. From here on this computer is the main one. */
  take(id: Id, release: ProvenRelease): void;
  /** The same on the owner's word alone, with a release of this computer and above every main before. `also` is stored with it, or nothing is. */
  takeOver(id: Id, release: ProvenRelease, also: (w: Writer) => void): void;
  /** It won't come. Nothing of it stays. */
  drop(id: Id): void;
  /** What a crash has left. */
  start(): Promise<void>;
  /** Once nothing is checked or deleted any more for these. */
  idle(ids: readonly Id[]): Promise<void>;
  /** At the end of the app. */
  settled(): Promise<void>;
}

export const createArriving = ({ core, git, readConfig, sessions, steps, folder, keepFree = MIN_FREE_DISK_BYTES, appFolder = APP_FOLDER, home }: ArrivingParts): Arriving => {
  const { store, clock, newId, log, dataDir, platform } = core;
  const { read } = store;
  const coming = new Map<Id, Incoming>();
  const working = new Map<Id, { stop: AbortController; done: Promise<void> }>();
  const stagingFor = ({ machineId, id }: HandoverRecord): Staging => stagingOf(folder, machineId, id);
  const disk = { keepFree };

  // The folder ---------------------------------------------------------------------

  const isSame = (a: string, b: string): boolean => holds(a, b) && holds(b, a);
  const isEmpty = (dir: string): boolean => !existsSync(dir) || (statSync(dir).isDirectory() && readdirSync(dir).length === 0);
  /** Whether another project has it, or will. */
  const needFree = ({ id, projectId }: HandoverRecord, root: string): void => {
    const known = read.projectByPath(root) ?? read.projects().find(project => isSame(project.rootPath, root));
    const isTaken = (known && known.id !== projectId) || read.handovers({ open: true }).some(other => other.id !== id && other.rootPath !== null && isSame(other.rootPath, root));
    if (isTaken) throw wrongFolder('Another project uses this folder');
  };
  const checkFolder: Arriving['checkFolder'] = async (handover, given) => {
    if (!path.isAbsolute(given)) throw new OrcError('invalid', 'Enter the full path of the folder');
    const wanted = path.resolve(given);
    if (isPrivate(wanted, dataDir, home) || holdsApp(wanted, appFolder)) throw wrongFolder('This folder belongs to a program. Choose another one');
    if (isEmpty(wanted)) {
      if (!statSync(path.dirname(wanted), { throwIfNoEntry: false })?.isDirectory()) throw wrongFolder('There is no such folder');
      needFree(handover, wanted);
      return { root: wanted, have: [] };
    }
    const found = await git.inspect(wanted);
    if (!found || !isSame(found.root, wanted)) throw wrongFolder('This folder is neither empty nor a clone of the project');
    needFree(handover, found.root);
    if ((await git.status(found.root)).dirty.length > 0) throw wrongFolder('This folder has changes without a commit');
    const have = [];
    for (const branch of found.branches.slice(0, MAX_BRANCHES_ASKED)) have.push(await git.head(found.root, `refs/heads/${branch}`));
    return { root: found.root, have: [...new Set([...have, ...(await git.receivedHeads(found.root, MAX_HAVE - MAX_BRANCHES_ASKED))])] };
  };

  /** Deletes what this computer has made there, unless somebody has used the folder since. */
  const giveBack = async ({ made, begin }: Manifest): Promise<void> => {
    if (made === null || !existsSync(made.folder)) return;
    const { folder: dir, wasThere } = made;
    const isOurs = async (): Promise<boolean> => {
      if (readdirSync(dir).every(name => name === '.git')) return true;
      const isClean = (await git.status(dir)).dirty.length === 0 && (await git.copyCandidates(dir)).length === 0;
      return isClean && (await git.head(dir)) === begin.base;
    };
    if (!(await isOurs())) return log('warn', 'The folder of a project that did not arrive has other files now, so it stays', { folder: dir });
    await platform.removeDir(dir, path.dirname(dir));
    if (wasThere) await mkdir(dir, { recursive: true });
  };
  const clean = async (handover: HandoverRecord): Promise<void> => {
    const staging = stagingFor(handover);
    const manifest = staging.read();
    if (manifest) await giveBack(manifest).catch(error => log('warn', 'The folder of a project that did not arrive could not be deleted', describeError(error)));
    await platform.removeDir(staging.root, folder);
  };
  const quietly = (work: Promise<void>): Promise<void> => work.catch(error => log('warn', 'What was left of a handover could not be deleted yet', describeError(error)));

  // What comes ---------------------------------------------------------------------

  const fail = (id: Id, error: unknown): void => {
    log('warn', 'A project could not be taken over', { handoverId: id, ...describeError(error) });
    steps.cancel(id, problemOf(error));
  };
  /** Whatever a message brings, the handover ends with it and not the connection. */
  const guarded = (id: Id, work: () => void): void => {
    try {
      work();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      fail(id, code === 'ENOSPC' || code === 'EDQUOT' ? new OrcError('unavailable', 'The disk is full', { problem: 'disk' }) : error);
    }
  };

  const begin: Arriving['begin'] = (id, { baseBranch, base, bytes, heads }) => {
    const handover = need(read.handover(id), 'handover');
    if (handover.state !== 'draining' || handover.rootPath === null) return;
    guarded(id, () => {
      if (bytes > LINK_MAX_PACK_BYTES + HANDOVER_MAX_ROWS_BYTES + MAX_FILES_BYTES) throw wrong('More is announced than a project can have');
      if (new Set(heads.map(({ taskId }) => taskId)).size < heads.length) throw wrong('A task has two heads');
      const staging = stagingFor(handover);
      staging.make();
      const begun = { baseBranch, base, bytes, heads };
      const root = handover.rootPath!;
      const manifest: Manifest = { begin: begun, made: isEmpty(root) ? { folder: root, wasThere: existsSync(root) } : null, config: null };
      staging.write(manifest);
      coming.set(id, { staging, manifest, digest: createDigest(begun), seq: 0, bytes: 0, files: 0, current: null, order: 0, seen: new Set() });
      store.tx(w => {
        w.updateHandover(id, { state: 'copying' }, clock());
        steps.emit(w, id);
      });
      steps.progress(id, 0, bytes);
      // Twice: as it travels, and then in the repository. The pack is checked again while it is unpacked.
      void statfs(path.dirname(folder)).then(
        ({ bavail, bsize }) => {
          if (bavail * bsize - 2 * bytes < keepFree) fail(id, new OrcError('unavailable', 'The disk is full', { problem: 'disk' }));
        },
      ).catch(() => {});
    });
  };

  const chunk: Arriving['chunk'] = (id, { seq, part, isLast }, bytes) => {
    const one = coming.get(id);
    // The rest of what was on its way when it was stopped.
    if (!one || read.handover(id)?.state !== 'copying') return;
    guarded(id, () => {
      if (seq !== one.seq + 1) throw wrong('A piece is missing');
      one.seq = seq;
      const name = part.kind === 'picture' ? part.pictureId : part.kind === 'log' ? part.gateRunId : '';
      const key = `${part.kind}/${name}`;
      if (one.current === null) {
        const order = ORDER.indexOf(part.kind);
        if (order < one.order || one.seen.has(key) || (name !== '' && !UUID.test(name)) || ++one.files > MAX_FILES) throw wrong('A file came out of order, or twice');
        one.order = order;
        one.seen.add(key);
        one.current = { key, kind: part.kind, file: createFile(one.staging.fileOf(part)), bytes: 0 };
      } else if (one.current.key !== key) throw wrong('A file ended too early');
      const { current } = one;
      current.bytes += bytes.length;
      one.bytes += bytes.length;
      if (current.bytes > LIMITS[current.kind] || one.bytes > one.manifest.begin.bytes) throw wrong('More came than was announced');
      current.file.write(bytes);
      one.digest.add(part, bytes, isLast);
      if (isLast) {
        current.file.finish();
        one.current = null;
      }
      steps.progress(id, one.bytes, one.manifest.begin.bytes);
    });
  };

  const end: Arriving['end'] = (id, digest) => {
    const one = coming.get(id);
    if (!one || read.handover(id)?.state !== 'copying' || working.has(id)) return;
    guarded(id, () => {
      if (one.current !== null || one.bytes !== one.manifest.begin.bytes || one.digest.end() !== digest) throw wrong('It did not arrive as it was sent');
      const stop = new AbortController();
      const done = prepare(need(read.handover(id), 'handover'), one, digest, stop.signal)
        .catch((error: unknown) => {
          if (!stop.signal.aborted) fail(id, error);
        })
        .finally(() => void working.delete(id));
      working.set(id, { stop, done });
    });
  };

  // Checking -----------------------------------------------------------------------

  /** An id here that belongs to something else than this project. */
  const isTaken = (projectId: Id, id: Id): boolean => {
    const owners = [
      read.task(id)?.projectId,
      read.session(id)?.projectId,
      read.session(read.turn(id)?.sessionId ?? '')?.projectId,
      read.message(id)?.projectId,
      read.question(id)?.projectId,
      read.hold(id)?.projectId,
      read.note(id)?.projectId,
    ];
    return owners.some(owner => owner !== undefined && owner !== projectId);
  };
  /** Its name has the id of the task, and words of a title that it may no longer have. */
  const isBranchOf = (taskId: Id, branch: string): boolean => {
    const own = taskBranch(taskId, '');
    return branch === own || (branch.startsWith(`${own}-`) && /^[\p{L}\p{N}\p{M}_-]{1,120}$/u.test(branch.slice(own.length + 1)));
  };

  const pause = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  const checkRows = async ({ projectId }: HandoverRecord, { staging, manifest: { begin: begun } }: Incoming, signal: AbortSignal): Promise<CheckedRows> => {
    const check = createRowCheck({ projectId, baseBranch: begun.baseBranch, isBranchOf, isTaken: id => isTaken(projectId, id) });
    let count = 0;
    for (const line of linesOf(staging.rows)) {
      check.take(line);
      if (++count % 200 !== 0) continue;
      await pause();
      signal.throwIfAborted();
    }
    const rows = check.end();
    const branches = new Map(rows.tasks.map(({ id, branch }) => [id, branch]));
    if (begun.heads.some(({ taskId }) => (branches.get(taskId) ?? null) === null)) throw wrong('Commits came for a task without a branch');
    return rows;
  };
  const checkFiles = async ({ staging, seen }: Incoming, { pictures, logs }: CheckedRows, signal: AbortSignal): Promise<void> => {
    const files = [...seen].filter(key => key.startsWith('picture/') || key.startsWith('log/'));
    if (files.length !== pictures.size + logs.size) throw wrong('Not the files that belong to it came');
    for (const id of logs) if (!seen.has(`log/${id}`)) throw wrong('A log is missing');
    for (const [id, bytes] of pictures) {
      if (!seen.has(`picture/${id}`)) throw wrong('A picture is missing');
      const data = readFileSync(staging.fileOf({ kind: 'picture', pictureId: id }));
      if (data.length !== bytes || 'refused' in checkPicture(data)) throw wrong('A picture is none that can be shown');
      await pause();
      signal.throwIfAborted();
    }
  };

  /** Brings the commits into the folder. Before the release, because Git can fail in many ways, and afterwards nothing may. */
  const receive = async (handover: HandoverRecord, { staging, manifest }: Incoming, rows: CheckedRows, signal: AbortSignal): Promise<string> => {
    const { begin: begun, made } = manifest;
    const given = handover.rootPath!;
    if (made) await git.makeCopy(given, begun.base);
    else if ((await git.status(given)).dirty.length > 0) throw wrongFolder('This folder has changes without a commit');
    // It was the main once, and has folders for its tasks still. On their branches nothing could arrive.
    for (const { worktree } of read.project(handover.projectId)?.rootPath === given ? read.tasks({ projectId: handover.projectId }) : []) {
      if (worktree === null || !existsSync(worktree)) continue;
      const { removed } = await git.removeWorktree(given, worktree);
      if (!removed) throw wrongFolder('A folder of a task of this project has changes without a commit, or is in use');
    }
    const branches = new Map(rows.tasks.map(({ id, branch }) => [id, branch]));
    const refAt = (ref: string): Promise<Sha | null> =>
      git.head(given, ref).catch((error: unknown) => {
        if (error instanceof OrcError && error.code === 'not_found') return null;
        throw error;
      });
    const bring = (refs: readonly ReceivedRef[]): Promise<void> =>
      git.receiveCommits(given, { pack: createReadStream(staging.pack), refs, base: null, limits: PROJECT_LIMITS, quarantine: path.join(folder, handover.machineId, QUARANTINE), signal, ...disk });
    const fresh: ReceivedRef[] = [{ ref: BASE, head: begun.base, expected: await refAt(BASE) }];
    const known: ReceivedRef[] = [];
    for (const { taskId, sha } of begun.heads) {
      const ref = taskRef(branches.get(taskId)!);
      const expected = await refAt(ref);
      if (expected === null) fresh.push({ ref, head: sha, expected });
      else if (expected !== sha) known.push({ ref, head: sha, expected });
    }
    await bring([...fresh, ...(await Promise.all(known.map(async ({ head }, i) => ({ ref: receivedRef(`moved-${i}`), head, expected: await refAt(receivedRef(`moved-${i}`)) }))))]);
    // Only now can they be compared. Work of its own on a branch of the same name must not be lost without a word.
    for (const { head, expected } of known) if (!(await git.isAncestor(given, expected!, head))) throw wrongFolder('A branch of this project has other commits in this folder');
    if (known.length > 0) await bring(known);
    const tips = [begun.base, ...begun.heads.map(({ sha }) => sha)];
    const named = rows.tasks.flatMap(({ baseSha, headSha }) => [baseSha, headSha].filter(sha => sha !== null));
    if ((await git.notIn(given, tips, named)).size > 0) throw wrong('A task names commits that did not come');
    // The owner is asked about `headSha`, so no work may go on with other commits than that.
    const heads = new Map(begun.heads.map(({ taskId, sha }) => [taskId, sha]));
    const ahead = await git.notIn(given, [begun.base], [...heads.values()]);
    for (const { id, headSha, isOpen } of rows.tasks) {
      const tip = heads.get(id);
      if (isOpen && tip !== undefined && headSha !== tip && (headSha !== null || ahead.has(tip))) throw wrong('A branch has commits that its task does not name');
    }
    signal.throwIfAborted();
    const before = await refAt(taskRef(begun.baseBranch));
    if (before !== null && !(await git.isAncestor(given, before, begun.base))) throw wrongFolder('The branch of the project has other commits in this folder');
    const settled = await git.settleBase(given, begun.baseBranch, begun.base);
    if (!settled.ok) throw wrongFolder('Files in this folder are in the way');
    // As Git spells it, which is how a folder that was added is known.
    return (await git.inspect(given))?.root ?? given;
  };

  const accountsHere = (from: Reader): ReadonlyMap<string, Id> =>
    new Map(
      from.accounts().flatMap(account => {
        const key = account.removedAt === null ? accountKeyOf(account) : null;
        return key === null ? [] : [[key, account.id] as const];
      }),
    );
  const freeName = (from: Reader, projectId: Id, name: string): string => {
    const taken = new Set(from.projects().flatMap(project => (project.id === projectId ? [] : [project.name.toLowerCase()])));
    let free = name;
    for (let number = 2; taken.has(free.toLowerCase()); number++) free = `${name} (${number})`;
    return free;
  };
  /** Read again each time: between the try and the release, anything here can change. */
  const arrivalOf = (from: Reader, { projectId, machineId, epoch }: HandoverRecord, rootPath: string, name: string, config: ProjectConfigSummary, pictures: ReadonlyMap<Id, Id>, runs: ReadonlyMap<Id, Id>): Arrival => {
    const accounts = accountsHere(from);
    return {
      projectId,
      machineId,
      epoch,
      name: freeName(from, projectId, name),
      rootPath,
      config,
      at: clock(),
      newId,
      accountOf: key => accounts.get(key) ?? null,
      pictureOf: id => pictures.get(id) ?? null,
      runOf: id => {
        const run = runs.get(id) ?? newId();
        return { id: run, logPath: logPathOf(dataDir, run) };
      },
    };
  };
  const rowsIn = function* (staging: Staging): Generator<HandoverRow> {
    for (const line of linesOf(staging.rows)) yield handoverRowSchema.parse(JSON.parse(line));
  };
  const nameIn = (staging: Staging): string => {
    for (const row of rowsIn(staging)) if (row.row === 'project') return row.name;
    throw wrong('There is no project');
  };
  const newIds = (staging: Staging, name: 'pictures' | 'logs'): Map<Id, Id> => new Map(readdirSync(path.join(staging.root, name)).map(id => [id, newId()]));

  const prepare = async (handover: HandoverRecord, one: Incoming, digest: string, signal: AbortSignal): Promise<void> => {
    const { id, machineId } = handover;
    const { staging, manifest } = one;
    const rows = await checkRows(handover, one, signal);
    await checkFiles(one, rows, signal);
    const root = await receive(handover, one, rows, signal);
    const config = summaryOf(await readConfig({ rootPath: root, baseBranch: manifest.begin.baseBranch }));
    signal.throwIfAborted();
    // Everything that could go wrong has to do so now: once the other one has given the project up, this has to work.
    try {
      store.tx(w => {
        w.importProject(rowsIn(staging), arrivalOf(w, handover, root, rows.project.name, config, newIds(staging, 'pictures'), newIds(staging, 'logs')));
        throw TRIED;
      });
    } catch (error) {
      if (error !== TRIED) throw error;
    }
    staging.write({ ...manifest, config });
    const accounts = accountsHere(read);
    const { mergePolicy, pushPolicy, approvalMode, copyFiles } = rows.project;
    const missingAccounts = rows.roles.flatMap(({ name: role, bindings }) =>
      bindings.flatMap(({ accountKey, provider, auth, alias }) => (accounts.has(accountKey) ? [] : [{ role, provider, auth, alias }])),
    );
    store.tx(w => {
      w.updateHandover(id, { state: 'prepared', digest, rootPath: root, review: { before: { mergePolicy, pushPolicy, approvalMode, copyFiles: [...copyFiles] }, missingAccounts } }, clock());
      steps.emit(w, id);
    });
    coming.delete(id);
    // When the connection has just broken, it hears this with the next one.
    if (sessions.state(machineId) === 'connected') sessions.send(machineId, linkMessage('handover.prepared', { handoverId: id, digest }));
  };

  // The project is here ----------------------------------------------------------------

  const bring = (from: string, to: string): void => {
    mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    try {
      linkSync(from, to);
    } catch {
      // Not every disk knows two names for one file.
      copyFileSync(from, to);
    }
  };

  /** Once nothing else works with its folder. The app waits for it before it ends. */
  const after = (id: Id, tidy: () => Promise<void>): void => {
    const done = (working.get(id)?.done ?? Promise.resolve()).then(() => quietly(tidy())).finally(() => void (working.get(id)?.done === done && working.delete(id)));
    working.set(id, { stop: new AbortController(), done });
  };

  const bringIn = (id: Id, release: ProvenRelease, also: (w: Writer) => void = () => {}): void => {
    const handover = need(read.handover(id), 'handover');
    const { projectId, machineId, rootPath } = handover;
    const { epoch } = release;
    const staging = stagingFor(handover);
    const manifest = staging.read();
    const config = manifest?.config ?? null;
    if (handover.state !== 'prepared' || rootPath === null || config === null) throw new OrcError('conflict', 'This project has not arrived here');
    const pictures = newIds(staging, 'pictures');
    const runs = newIds(staging, 'logs');
    const brought: string[] = [];
    try {
      // Without a pause until they are stored, or they would be cleared away as files that nobody has.
      for (const [old, fresh] of pictures) {
        const to = path.join(dataDir, 'pictures', fresh);
        bring(staging.fileOf({ kind: 'picture', pictureId: old }), to);
        brought.push(to);
      }
      for (const [old, fresh] of runs) {
        const to = logPathOf(dataDir, fresh);
        bring(staging.fileOf({ kind: 'log', gateRunId: old }), to);
        brought.push(to);
      }
      store.tx(w => {
        const at = clock();
        also(w);
        w.importProject(rowsIn(staging), arrivalOf(w, { ...handover, epoch }, rootPath, nameIn(staging), config, pictures, runs));
        w.saveRelease(release);
        w.updateHandover(id, { state: 'released' }, at);
        w.updateHandover(id, { state: 'done' }, at);
        emitProject(w, projectId, at, 'project.created');
        emitRoles(w, projectId, at);
        w.emit({ type: 'rules.updated', payload: { projectId, rules: need(w.project(projectId), 'project').rules }, projectId, at });
        steps.emit(w, id);
      });
    } catch (error) {
      // This may be all there is of the project, so it stays as it was for another try.
      for (const file of brought) rmSync(file, { force: true });
      throw error;
    }
    log('info', 'This computer is the main one of another project now', { projectId, machineId, epoch });
    after(id, () => platform.removeDir(staging.root, folder));
  };

  const drop: Arriving['drop'] = id => {
    const handover = need(read.handover(id), 'handover');
    coming.get(id)?.current?.file.close();
    coming.delete(id);
    working.get(id)?.stop.abort();
    after(id, () => clean(handover));
  };

  return {
    checkFolder,
    begin,
    chunk,
    end,
    take: (id, release) => bringIn(id, release),
    takeOver: bringIn,
    drop,
    start: async () => {
      // Those that are over, and whose folder is still there.
      for (const handover of read.handovers({ open: false })) if (handover.direction === 'in' && existsSync(stagingFor(handover).root)) {
        if (handover.state === 'done') await quietly(platform.removeDir(stagingFor(handover).root, folder));
        else await quietly(clean(handover));
      }
    },
    idle: async ids => void (await Promise.all(ids.map(id => working.get(id)?.done))),
    settled: async () => void (await Promise.all([...working.values()].map(({ stop, done }) => {
      stop.abort();
      return done;
    }))),
  };
};
