import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { InstallableName, InstallPhase, ProviderId } from '@orc/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentInstaller } from './agentInstaller.ts';
import { AGENT_PACKAGES, type AgentDownload, type AgentPackages } from './agentPackages.ts';
import type { Os } from './environment.ts';
import { createPlatform } from './platform.ts';
import { ownExe } from './programs.ts';

const system: Os = process.platform === 'win32' ? 'windows' : 'macos';
const platform = createPlatform();
let root: string;
let dir: string;
let server: http.Server;
let base: string;
/** How the pretend registry answers. */
let answer: (response: http.ServerResponse) => void;

/** A package as its maker packs it, with a "program" that is only a text with its version. */
const pack = async (name: InstallableName, says: string): Promise<Buffer> => {
  const source = mkdtempSync(path.join(root, 'source-'));
  // Git comes as a zip file without a folder around it.
  const isGit = name === 'git';
  const exe = isGit ? path.join(source, 'cmd', 'git.exe') : ownExe(path.join(source, 'package'), name, system);
  mkdirSync(path.dirname(exe), { recursive: true });
  writeFileSync(exe, says);
  const made = isGit ? 'made.zip' : 'made.tgz';
  const tar = system === 'windows' ? 'C:\\Windows\\System32\\tar.exe' : '/usr/bin/tar';
  const { code, stderr } = await platform.exec(tar, isGit ? ['-acf', made, 'cmd'] : ['-czf', made, 'package'], { cwd: source, env: platform.minimalEnv(), timeoutMs: 30_000 });
  if (code !== 0) throw new Error(stderr);
  return readFileSync(path.join(source, made));
};

const listed = (content: Buffer, more: Partial<AgentDownload> = {}): AgentDownload => ({
  url: `${base}/package.tgz`,
  integrity: `sha512-${createHash('sha512').update(content).digest('base64')}`,
  bytes: content.length,
  unpackedBytes: 100,
  ...more,
});

const installer = (download: AgentDownload | null, version = '2.0.0') => {
  const entry = { version, systems: download ? { [`${system}-${process.arch}`]: download } : {} } satisfies AgentPackages[ProviderId];
  return createAgentInstaller({
    system,
    systemRoot: process.env.SystemRoot ?? 'C:\\Windows',
    dir,
    packages: { claude: entry, codex: entry, git: entry },
    exec: platform.exec,
    minimalEnv: platform.minimalEnv,
    findProgram: async (_name, file) => (file && existsSync(file) ? { path: file, version: readFileSync(file, 'utf8'), source: 'setting' } : null),
    silenceMs: 300,
  });
};
const run = (made: ReturnType<typeof installer>, name: InstallableName = 'claude', signal = new AbortController().signal, onProgress: (phase: InstallPhase, bytes: number) => void = () => {}) =>
  made.installProgram(name, { signal, onProgress });
const installed = (name: InstallableName = 'claude', version = '2.0.0') => ownExe(path.join(dir, name, version), name, system);
const unfinished = () => readdirSync(dir).filter(name => name.startsWith('.'));

beforeEach(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'orc-install čš 猫-'));
  dir = path.join(root, 'programs');
  server = http.createServer((_request, response) => answer(response));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('the pinned packages', () => {
  it('are all from their makers, with a checksum, and there for this computer', () => {
    const { git, ...agents } = AGENT_PACKAGES;
    for (const { systems } of Object.values(agents)) {
      expect(Object.keys(systems)).toContain(`${system}-${process.arch}`);
      for (const { url, integrity } of Object.values(systems)) {
        expect(url).toMatch(/^https:\/\/registry\.npmjs\.org\//);
        expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
      }
    }
    expect(Object.keys(git.systems)).toEqual(['windows-x64', 'windows-arm64']);
    for (const { url, integrity } of Object.values(git.systems)) {
      expect(url).toMatch(/^https:\/\/github\.com\/git-for-windows\/git\/releases\/download\//);
      expect(integrity).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
    }
  });
});

describe('installProgram', () => {
  it.each(['claude', 'codex'] as const)('installs %s and says how far it is', async name => {
    const content = await pack(name, '2.0.0');
    answer = response => response.end(content);
    const phases: InstallPhase[] = [];
    let last = 0;

    expect(await run(installer(listed(content)), name, undefined, (phase, bytes) => (phases.push(phase), (last = bytes)))).toEqual({ ok: true });
    expect(readFileSync(installed(name), 'utf8')).toBe('2.0.0');
    expect([...new Set(phases)]).toEqual(['downloading', 'unpacking', 'testing']);
    expect(last).toBe(content.length);
    expect(unfinished()).toEqual([]);
  });

  it.runIf(system === 'windows')('installs Git, which comes in a zip file with another kind of checksum', async () => {
    const content = await pack('git', '2.0.0');
    answer = response => response.end(content);
    const integrity = `sha256-${createHash('sha256').update(content).digest('base64')}`;

    expect(await run(installer(listed(content, { integrity })), 'git')).toEqual({ ok: true });
    expect(readFileSync(installed('git'), 'utf8')).toBe('2.0.0');
    expect(await run(installer(listed(content, { integrity: `sha256-${'A'.repeat(43)}=` })), 'git')).toMatchObject({ ok: false, problem: 'changed' });
  });

  it('replaces a copy of the same version that is broken', async () => {
    mkdirSync(path.dirname(installed()), { recursive: true });
    writeFileSync(installed(), 'broken');
    const content = await pack('claude', '2.0.0');
    answer = response => response.end(content);

    expect(await run(installer(listed(content)))).toEqual({ ok: true });
    expect(readFileSync(installed(), 'utf8')).toBe('2.0.0');
  });

  it('leaves nothing behind when something is wrong', async () => {
    const content = await pack('claude', '2.0.0');
    const other = await pack('claude', '6.6.6');
    const send = (body: Buffer) => () => (answer = response => response.end(body));
    const cases: [string, () => unknown, AgentDownload | null][] = [
      ['changed', send(other), listed(content, { bytes: other.length })],
      ['changed', send(Buffer.concat([content, content])), listed(content)],
      ['broken', send(other), listed(other)],
      ['failed', send(Buffer.from('no archive')), listed(Buffer.from('no archive'))],
      ['failed', send(content), null],
      ['disk', send(content), listed(content, { unpackedBytes: 1e18 })],
      ['unreachable', () => (answer = response => response.writeHead(404).end()), listed(content)],
      // Half of it, and then the connection is gone.
      ['unreachable', () => (answer = response => (response.writeHead(200, { 'content-length': content.length }), response.write(content.subarray(0, 20), () => response.destroy()))), listed(content)],
      // Half of it, and then silence.
      ['unreachable', () => (answer = response => void response.write(content.subarray(0, 20))), listed(content)],
      ['unreachable', () => {}, listed(content, { url: 'http://127.0.0.1:1/package.tgz' })],
    ];
    for (const [problem, prepare, download] of cases) {
      prepare();
      expect(await run(installer(download))).toMatchObject({ ok: false, problem });
      expect(existsSync(installed())).toBe(false);
      expect(existsSync(dir) ? unfinished() : []).toEqual([]);
    }
  });

  it('stops in the middle of the download', async () => {
    const content = await pack('claude', '2.0.0');
    const stopping = new AbortController();
    answer = response => void response.write(content.subarray(0, 20));

    expect(await run(installer(listed(content)), 'claude', stopping.signal, () => stopping.abort())).toMatchObject({ ok: false });
    expect(existsSync(installed())).toBe(false);
    expect(unfinished()).toEqual([]);
  });
});

describe('removeProgram and tidyPrograms', () => {
  const put = (name: ProviderId, version: string) => {
    mkdirSync(path.dirname(installed(name, version)), { recursive: true });
    writeFileSync(installed(name, version), version);
  };

  it('removes every version of the one that was named', async () => {
    put('claude', '2.0.0');
    put('claude', '1.9.0');
    put('codex', '2.0.0');
    await installer(null).removeProgram('claude');
    expect([installed('claude'), installed('claude', '1.9.0'), installed('codex')].map(file => existsSync(file))).toEqual([false, false, true]);
    await installer(null).removeProgram('claude');
  });

  it.runIf(system === 'windows')('keeps all of it while the program is in use', { timeout: 30_000 }, async () => {
    put('claude', '2.0.0');
    // Windows doesn't move a folder that a process stands in, as it doesn't with one whose program runs.
    const holder = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 20_000)'], { cwd: path.dirname(installed()) });
    await new Promise(resolve => holder.stdout.once('data', resolve));
    try {
      await expect(installer(null).removeProgram('claude')).rejects.toMatchObject({ code: 'busy' });
      expect(existsSync(installed())).toBe(true);
    } finally {
      await new Promise(resolve => (holder.once('close', resolve), holder.kill()));
    }
  });

  it('keeps the newest version and deletes what was cut off', async () => {
    put('claude', '2.0.10');
    put('claude', '2.0.9');
    mkdirSync(path.join(dir, '.incoming-1', 'files'), { recursive: true });
    mkdirSync(path.join(dir, '.old-1'));
    await installer(null).tidyPrograms();
    expect(readdirSync(dir)).toEqual(['claude']);
    expect(readdirSync(path.join(dir, 'claude'))).toEqual(['2.0.10']);
  });

  it('has nothing to do where nothing was installed', async () => {
    await installer(null).tidyPrograms();
    expect(existsSync(dir)).toBe(false);
  });
});
