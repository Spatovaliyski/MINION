/**
 * Gets Git and the programs of the agents for the owner: the maker's own package, in the one version that is
 * pinned with its checksum. Everything happens beside the final folder, which appears only at the
 * end, so a download that breaks off or is stopped leaves nothing that could be started.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { OrcError, type InstallableName, type InstallProblem, type InstallResult, type Platform } from '@orc/contracts';
import type { AgentDownload, AgentPackages } from './agentPackages.ts';
import type { Os } from './environment.ts';
import { removeDir, sharedDir } from './folders.ts';
import { installAppleGit } from './macGit.ts';
import { ownExe, ownVersions } from './programs.ts';
import { freeDisk } from './resources.ts';

/** How the folders start that are not finished, or not wanted any more. */
const INCOMING = '.incoming-';
const OLD = '.old-';
/** What is inside an incoming one. */
const PACKAGE_FILE = 'package';
const FILES = 'files';
/** A connection that brings nothing for this long is taken as broken. */
const SILENCE_MS = 30_000;
const UNPACK_TIMEOUT_MS = 5 * 60_000;
/** Room that stays free, because a full disk stops more than an install. */
const SPARE_BYTES = 200 * 1024 * 1024;
/** Virus scanners hold on to new files for a moment, and Windows then refuses the new name. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_WAIT_MS = 5_000;

export class Problem extends Error {
  readonly problem: InstallProblem;
  constructor(problem: InstallProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** Makers give one of these two. */
const CHECKSUM = /^(sha256|sha512)-(.+)$/;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';

export interface AgentInstallerDeps {
  system: Os;
  systemRoot: string;
  /** Where the programs go: one folder for each, and in it one for each version. */
  dir: string;
  packages: AgentPackages;
  exec: Platform['exec'];
  minimalEnv: Platform['minimalEnv'];
  findProgram: Platform['findProgram'];
  silenceMs?: number;
  /** How often to look whether Apple's window has done its work. */
  lookEveryMs?: number;
}

export type AgentInstaller = Pick<Platform, 'programPackage' | 'installProgram' | 'removeProgram' | 'tidyPrograms'>;

export const createAgentInstaller = ({ system, systemRoot, dir, packages, exec, minimalEnv, findProgram, silenceMs = SILENCE_MS, lookEveryMs }: AgentInstallerDeps): AgentInstaller => {
  const downloadOf = (name: InstallableName): AgentDownload | undefined => packages[name].systems[`${system}-${process.arch}`];

  /** There is no package of Git for a Mac: Apple brings it with its developer tools. */
  const isApples = (name: InstallableName): boolean => name === 'git' && system === 'macos';

  const move = async (from: string, to: string): Promise<void> => {
    const giveUp = Date.now() + RENAME_WAIT_MS;
    for (;;) {
      try {
        return await rename(from, to);
      } catch (error) {
        if (!HELD.has(codeOf(error)) || Date.now() > giveUp) throw error;
        await sleep(100);
      }
    }
  };

  /** What stays is deleted by the next `tidyPrograms`. */
  const discard = (folder: string): Promise<void> => removeDir(folder, dir).catch(() => {});

  /** Renamed first: that works as a whole or not at all, where deleting could stop half way at a program that runs. */
  const retire = async (folder: string): Promise<void> => {
    const aside = path.join(dir, `${OLD}${randomUUID()}`);
    try {
      await move(folder, aside);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return;
      if (HELD.has(codeOf(error))) throw new OrcError('busy', 'This program still runs. Try again when its agents are done');
      throw error;
    }
    await discard(aside);
  };

  const download = async ({ url, integrity, bytes }: AgentDownload, file: string, signal: AbortSignal, onBytes: (received: number) => void): Promise<void> => {
    const silence = new AbortController();
    const giveUp = () => silence.abort(new Error(`Nothing came for ${silenceMs} ms`));
    let timer = setTimeout(giveUp, silenceMs);
    const [, algorithm = 'sha512', checksum] = CHECKSUM.exec(integrity) ?? [];
    const hash = createHash(algorithm);
    let received = 0;
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        clearTimeout(timer);
        timer = setTimeout(giveUp, silenceMs);
        received += chunk.length;
        // Whatever this is, it must not fill the disk.
        if (received > bytes) return done(new Problem('changed', `More than ${bytes} bytes came`));
        hash.update(chunk);
        onBytes(received);
        done(null, chunk);
      },
    });
    const either = AbortSignal.any([signal, silence.signal]);
    try {
      const answer = await fetch(url, { signal: either });
      if (!answer.ok || !answer.body) throw new Error(`The server answered ${answer.status}`);
      await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(file), { signal: either });
    } catch (error) {
      if (error instanceof Problem || codeOf(error) === 'ENOSPC') throw error;
      const { message, cause } = (silence.signal.aborted ? silence.signal.reason : error) as Error;
      throw new Problem('unreachable', cause instanceof Error ? `${message}: ${cause.message}` : message);
    } finally {
      clearTimeout(timer);
    }
    if (hash.digest('base64') !== checksum) throw new Problem('changed', `The checksum of ${url} is another one`);
  };

  /** Only names inside `folder`: the tar of Windows can't open a path with letters that its code page lacks, such as of a user name. */
  const unpack = async (folder: string, file: string, to: string, hasOuterFolder: boolean, signal: AbortSignal): Promise<void> => {
    await mkdir(path.join(folder, to));
    // Both systems bring it. By its full path, so that no other one on PATH is taken.
    const tar = system === 'windows' ? path.win32.join(systemRoot, 'System32', 'tar.exe') : '/usr/bin/tar';
    // It finds out by itself how the file is packed.
    const args = ['-xf', file, '-C', to, ...(hasOuterFolder ? ['--strip-components', '1'] : [])];
    const { code, stderr, error } = await exec(tar, args, { cwd: folder, env: minimalEnv(), timeoutMs: UNPACK_TIMEOUT_MS, signal });
    signal.throwIfAborted();
    if (code !== 0) throw new Problem('failed', `Unpacking ended with ${code ?? error}: ${stderr.slice(0, 300)}`);
  };

  const install = async (name: InstallableName, { signal, onProgress }: Parameters<Platform['installProgram']>[1]): Promise<void> => {
    if (isApples(name)) {
      onProgress('system', 0);
      return installAppleGit({ exec, minimalEnv, findProgram, signal, ...(lookEveryMs !== undefined && { lookEveryMs }) });
    }
    const wanted = downloadOf(name);
    if (!wanted) throw new Problem('failed', `There is no package of ${name} for this computer`);
    const { version } = packages[name];
    await sharedDir(dir, system, systemRoot);
    const free = await freeDisk(dir);
    if (free < wanted.bytes + wanted.unpackedBytes + SPARE_BYTES) throw new Problem('disk', `Only ${free} bytes are free`);

    const incoming = path.join(dir, `${INCOMING}${randomUUID()}`);
    try {
      await mkdir(incoming);
      await download(wanted, path.join(incoming, PACKAGE_FILE), signal, received => onProgress('downloading', received));
      signal.throwIfAborted();
      onProgress('unpacking', wanted.bytes);
      // Every npm package has one folder around its files. That of Git has none.
      await unpack(incoming, PACKAGE_FILE, FILES, name !== 'git', signal);
      const unpacked = path.join(incoming, FILES);
      onProgress('testing', wanted.bytes);
      const found = await findProgram(name, ownExe(unpacked, name, system));
      if (found?.version !== version) throw new Problem('broken', found ? `It says that it is version ${found.version}` : 'It does not start');
      signal.throwIfAborted();
      const folder = path.join(dir, name, version);
      await mkdir(path.dirname(folder), { recursive: true });
      // One of this version that is there already didn't work, or nobody would have asked.
      await retire(folder);
      await move(unpacked, folder);
    } finally {
      await discard(incoming);
    }
  };

  return {
    programPackage: name => {
      if (isApples(name)) return { version: null, downloadBytes: null };
      const found = downloadOf(name);
      return found ? { version: packages[name].version, downloadBytes: found.bytes } : null;
    },
    installProgram: async (name, options): Promise<InstallResult> => {
      try {
        await install(name, options);
        return { ok: true };
      } catch (error) {
        const problem = error instanceof Problem ? error.problem : codeOf(error) === 'ENOSPC' ? 'disk' : 'failed';
        return { ok: false, problem, detail: error instanceof Error ? error.message : String(error) };
      }
    },
    removeProgram: async name => {
      for (const { folder } of ownVersions(dir, name)) await retire(folder);
    },
    tidyPrograms: async () => {
      const names = await readdir(dir).catch(() => []);
      for (const name of names) if (name.startsWith(INCOMING) || name.startsWith(OLD)) await discard(path.join(dir, name));
      for (const name of Object.keys(packages) as InstallableName[]) for (const { folder } of ownVersions(dir, name).slice(1)) await retire(folder).catch(() => {});
    },
  };
};
