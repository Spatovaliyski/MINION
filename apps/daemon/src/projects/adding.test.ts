import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CloneView, Platform } from '@orc/contracts';
import { startBench, testPlatform, waitFor, type Bench } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';
import { isFolderName } from './cloning.ts';
import { folderForClones, isPrivate } from './ownFolder.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
let server: http.Server;
let url: string;
/** Lets the server answer what is asked under /held. */
let release: () => void;
/** A folder to clone into and to make projects in, beside the data of the app. */
let code: string;

/** Nothing of the developer's own Git settings applies, so no helper of theirs is asked for a password. */
const isolated = (): Partial<Platform> => {
  const real = testPlatform(path.join(process.cwd(), 'unused'));
  return { minimalEnv: (extra, options) => real.minimalEnv({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra }, options) };
};

beforeEach(async () => {
  bench = await startBench([], { platform: isolated() });
  code = path.join(bench.dir, 'code');
  mkdirSync(code);
  const platform = testPlatform(path.join(bench.dir, 'data'));
  const served = path.join(bench.dir, 'served');
  mkdirSync(served);
  await runGit(platform, served, 'clone', '--quiet', '--bare', bench.repo, 'project.git');
  await runGit(platform, path.join(served, 'project.git'), 'update-server-info');
  const held = new Promise<void>(done => (release = done));
  server = http.createServer(async (request, response) => {
    let { pathname } = new URL(request.url ?? '', 'http://served');
    // Never answered, as by a server that hangs.
    if (pathname.startsWith('/slow')) return;
    if (pathname.startsWith('/held')) {
      await held;
      pathname = pathname.slice('/held'.length);
    }
    try {
      response.end(readFileSync(path.join(served, pathname)));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  await bench.stop();
});

const startClone = (address: string, name = 'project', parent = code) => bench.browser.ask('startClone', { body: { address, parent, name } });
const clone = async (): Promise<CloneView | null> => (await bench.browser.call('getClone')).clone;
const stopClone = async (id?: string) => bench.browser.call('stopClone', { params: { id: id ?? (await clone())!.id } });
const ended = async (): Promise<CloneView> => {
  let view: CloneView | null = null;
  await vi.waitFor(async () => expect((view = await clone())?.state).not.toBe('cloning'), { timeout: 60_000, interval: 100 });
  return view!;
};

it('clones into a new folder that is then added like any other', async () => {
  const started = await startClone(`${url}/project.git`);
  expect(started.json).toMatchObject({ state: 'cloning', folder: path.join(code, 'project') });
  expect(await ended()).toMatchObject({ state: 'done', problem: null });
  expect(readdirSync(code)).toEqual(['project']);
  const project = await bench.browser.call('addProject', { body: { rootPath: path.join(code, 'project') } });
  expect(project.name).toBe('project');
  await stopClone();
  expect(await clone()).toBeNull();
});

it('leaves nothing behind after a failure or a stop, and runs one clone at a time', async () => {
  await startClone(`${url}/nothing.git`);
  expect(await ended()).toMatchObject({ state: 'failed', problem: { reason: 'not_found' } });
  expect(readdirSync(code)).toEqual([]);

  const older = (await clone())!.id;
  await startClone(`${url}/slow.git`);
  expect((await startClone(`${url}/project.git`, 'second')).status).toBe(409);
  await waitFor('the folder Git writes into', () => readdirSync(code).length === 1);
  // A page that still shows the one that failed leaves the new one alone.
  await stopClone(older);
  expect(await clone()).toMatchObject({ state: 'cloning', address: `${url}/slow.git`, parent: code, name: 'project' });
  await stopClone();
  expect(await clone()).toBeNull();
  expect(readdirSync(code)).toEqual([]);
  expect(readdirSync(path.join(bench.dataDir, 'clones'))).toEqual([]);
});

it('ends a clone when the app stops, and clears what a crash left', async () => {
  await startClone(`${url}/slow.git`);
  await bench.restart();
  expect(readdirSync(code)).toEqual([]);

  const part = path.join(code, '.minion-clone-1234');
  const other = path.join(code, 'mine');
  for (const folder of [part, other]) mkdirSync(folder);
  writeFileSync(path.join(bench.dataDir, 'clones', 'left.json'), JSON.stringify({ part }));
  writeFileSync(path.join(bench.dataDir, 'clones', 'wrong.json'), JSON.stringify({ part: other }));
  await bench.restart();
  expect(readdirSync(code)).toEqual(['mine']);
});

it('goes on when the note of a clone cannot be deleted, during a clone and at the start', async () => {
  await startClone(`${url}/held/project.git`);
  const notes = path.join(bench.dataDir, 'clones');
  const [note = ''] = readdirSync(notes);
  // A folder in its place, which deleting a file refuses as a locked drive would.
  rmSync(path.join(notes, note));
  mkdirSync(path.join(notes, note));
  release();
  expect(await ended()).toMatchObject({ state: 'done' });

  const part = path.join(code, '.minion-clone-1234');
  mkdirSync(part);
  writeFileSync(path.join(notes, 'z.json'), JSON.stringify({ part }));
  await bench.restart();
  expect(readdirSync(code)).toEqual(['project']);
});

it('refuses what it must not clone, and writes a password nowhere', async () => {
  const taken = path.join(code, 'taken');
  mkdirSync(taken);
  const refused = async (address: string, name?: string, parent?: string) => (await startClone(address, name, parent)).json.error.details.reason;
  expect(await refused('ext::sh -c calc')).toBe('address');
  expect(await refused(bench.repo)).toBe('address');
  expect(await refused('https://me:hunter2hunter2@example.com/a.git')).toBe('credentials');
  expect(await refused('https://example.com/ghp_abcdefghijklmnopqrstuvwxyz.git')).toBe('credentials');
  expect(await refused(`${url}/project.git`, 'taken')).toBe('exists');
  expect(await refused(`${url}/project.git`, '..')).toBe('name');
  expect(await refused(`${url}/project.git`, 'a', 'relative')).toBe('folder');
  expect(await refused(`${url}/project.git`, 'a', bench.dataDir)).toBe('folder');
  expect(await clone()).toBeNull();
  const log = path.join(bench.dataDir, 'logs', 'daemon.log');
  expect(existsSync(log) ? readFileSync(log, 'utf8') : '').not.toContain('hunter2');
  expect(JSON.stringify(bench.events())).not.toContain('hunter2');
});

it('makes a folder a repository with exactly what the owner was shown', async () => {
  const rootPath = path.join(code, 'plain');
  const put = (name: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(rootPath, name)), { recursive: true });
    writeFileSync(path.join(rootPath, name), text);
  };
  put('.gitignore', 'out/\n');
  put('app.js', 'code');
  put('.env', 'KEY=1');
  put('.env.example', 'KEY=');
  put('node_modules/m/index.js', 'm');
  put('out/app.js', 'built');
  put('target/readme.md', 'not a build folder without Cargo.toml');
  put('video.bin', Buffer.alloc(11 * 1024 * 1024));

  const refused = await bench.browser.ask('addProject', { body: { rootPath } });
  expect(refused.json.error.details).toMatchObject({ reason: 'no_repository' });

  const preview = await bench.browser.call('previewFirstCommit', { body: { rootPath } });
  expect(preview.files).toMatchObject({ count: 4, paths: ['.env.example', '.gitignore', 'app.js', 'target/readme.md'] });
  expect(preview.leftOut.map(({ why, paths }) => [why, paths])).toEqual([
    ['secret', ['.env']],
    ['large', ['video.bin']],
    ['dependencies', ['node_modules/']],
    ['ignored', ['out/']],
  ]);
  expect(existsSync(path.join(rootPath, '.git'))).toBe(false);

  // Another file than those of the list must not slip in.
  put('late.js', 'new');
  const stale = await bench.browser.ask('makeFirstCommit', { body: { rootPath, fingerprint: preview.fingerprint, includeLarge: false } });
  expect(stale.json.error).toMatchObject({ code: 'stale', details: { reason: 'changed' } });
  expect(existsSync(path.join(rootPath, '.git'))).toBe(false);

  const { fingerprint } = await bench.browser.call('previewFirstCommit', { body: { rootPath } });
  await bench.browser.call('makeFirstCommit', { body: { rootPath, fingerprint, includeLarge: false } });
  const git = (...args: string[]) => runGit(testPlatform(bench.dataDir), rootPath, ...args);
  expect((await git('ls-files')).split('\n')).toEqual(['.env.example', '.gitignore', 'app.js', 'late.js', 'target/readme.md']);
  expect(await git('status', '--porcelain')).toBe('');
  expect(readFileSync(path.join(rootPath, '.env'), 'utf8')).toBe('KEY=1');
  expect(readFileSync(path.join(rootPath, '.gitignore'), 'utf8')).toContain('\nnode_modules/\n/.env\n/video.bin\n');
  expect((await bench.browser.call('addProject', { body: { rootPath } })).name).toBe('plain');
});

it('leaves out what a tool fills in a project further down', async () => {
  const rootPath = path.join(code, 'mixed');
  const names = [
    'api/Api.csproj',
    'api/bin/a.dll',
    'api/obj/a.json',
    'ios/Podfile',
    'ios/Pods/p/a.m',
    'game/ProjectSettings/ProjectVersion.txt',
    'game/Library/cache',
    'web/app.js',
    'web/bin/run.js',
  ];
  for (const name of names) {
    mkdirSync(path.dirname(path.join(rootPath, name)), { recursive: true });
    writeFileSync(path.join(rootPath, name), 'x');
  }
  const preview = await bench.browser.call('previewFirstCommit', { body: { rootPath } });
  expect(preview.files.paths).toEqual(['api/Api.csproj', 'game/ProjectSettings/ProjectVersion.txt', 'ios/Podfile', 'web/app.js', 'web/bin/run.js']);
  expect(preview.leftOut.map(({ why, paths }) => [why, paths])).toEqual([['dependencies', ['api/bin/', 'api/obj/', 'game/Library/', 'ios/Pods/']]]);

  await bench.browser.call('makeFirstCommit', { body: { rootPath, fingerprint: preview.fingerprint, includeLarge: false } });
  expect(await runGit(testPlatform(bench.dataDir), rootPath, 'status', '--porcelain')).toBe('');
  const ignored = readFileSync(path.join(rootPath, '.gitignore'), 'utf8').split('\n');
  expect(ignored).toEqual(expect.arrayContaining(['/api/bin/', '/api/obj/', '/ios/Pods/', '/game/Library/']));
  expect(ignored).not.toContain('bin/');
});

it('gives a repository without a commit its first one, with only what was shown', async () => {
  const rootPath = path.join(code, 'empty');
  mkdirSync(rootPath);
  const git = (...args: string[]) => runGit(testPlatform(bench.dataDir), rootPath, ...args);
  await git('init', '--quiet');
  await git('remote', 'add', 'origin', 'https://example.com/me/empty.git');
  writeFileSync(path.join(rootPath, 'app.js'), 'code');
  writeFileSync(path.join(rootPath, '.env'), 'KEY=1');
  // Staged before, so it would be committed although it was not on the list.
  await git('add', '.env');
  expect((await bench.browser.ask('addProject', { body: { rootPath } })).json.error.details).toMatchObject({ reason: 'no_commit' });

  const { fingerprint, files } = await bench.browser.call('previewFirstCommit', { body: { rootPath } });
  expect(files.paths).toEqual(['app.js']);
  await bench.browser.call('makeFirstCommit', { body: { rootPath, fingerprint, includeLarge: false } });
  expect((await git('ls-files')).split('\n')).toEqual(['.gitignore', 'app.js']);
  expect(await git('remote', 'get-url', 'origin')).toBe('https://example.com/me/empty.git');
  expect((await bench.browser.call('addProject', { body: { rootPath } })).name).toBe('empty');
});

it('says what went wrong when Git cannot make the first commit', async () => {
  const rootPath = path.join(code, 'odd');
  // A folder where the file belongs, so the lines can't be written.
  mkdirSync(path.join(rootPath, '.gitignore'), { recursive: true });
  writeFileSync(path.join(rootPath, '.env'), 'KEY=1');
  const { fingerprint } = await bench.browser.call('previewFirstCommit', { body: { rootPath } });
  const failed = await bench.browser.ask('makeFirstCommit', { body: { rootPath, fingerprint, includeLarge: false } });
  expect(failed.json.error.details).toMatchObject({ reason: 'commit_failed', detail: 'The .gitignore of this folder is not an ordinary file' });
  expect(existsSync(path.join(rootPath, '.git'))).toBe(false);
});

it('takes the large files when the owner wants them', async () => {
  const rootPath = path.join(code, 'media');
  mkdirSync(rootPath);
  writeFileSync(path.join(rootPath, 'video.bin'), Buffer.alloc(11 * 1024 * 1024));
  const { fingerprint } = await bench.browser.call('previewFirstCommit', { body: { rootPath } });
  await bench.browser.call('makeFirstCommit', { body: { rootPath, fingerprint, includeLarge: true } });
  expect(await runGit(testPlatform(bench.dataDir), rootPath, 'ls-files')).toBe('video.bin');
  expect(existsSync(path.join(rootPath, '.gitignore'))).toBe(false);
});

it('makes no repository where there is one, or where more than a project is', async () => {
  const refused = async (rootPath: string) => (await bench.browser.ask('previewFirstCommit', { body: { rootPath } })).json.error.details.reason;
  expect(await refused(bench.repo)).toBe('has_repository');
  mkdirSync(path.join(bench.repo, 'sub'));
  expect(await refused(path.join(bench.repo, 'sub'))).toBe('has_repository');
  // It holds the data of the app, with the sign-ins of the accounts.
  expect(await refused(bench.dir)).toBe('private_folder');
  expect(await refused(bench.dataDir)).toBe('private_folder');
  expect(await refused(path.parse(bench.dir).root)).toBe('private_folder');
  expect(await refused(path.join(bench.dir, 'gone'))).toBe('no_folder');
  expect(await refused('relative')).toBe('not_absolute');
});

it('knows the folders of the home folder that hold sign-ins, and names that are no folder', () => {
  const home = path.join(bench.dir, 'home');
  const data = path.join(bench.dir, 'data');
  for (const folder of ['.claude', path.join('.codex', 'x'), '.ssh']) expect(isPrivate(path.join(home, folder), data, home)).toBe(true);
  for (const folder of [home, path.join(home, 'code'), path.join(home, 'code', '.config')]) expect(isPrivate(folder, data, home)).toBe(false);
  expect(['a', 'My project'].every(isFolderName)).toBe(true);
  for (const name of ['', '.git', 'a/b', 'a\\b', 'a:b', 'con', 'NUL.txt', 'a.', 'a*']) expect(isFolderName(name)).toBe(false);
});

it('suggests to clone beside the latest project, or where people keep them', () => {
  const home = path.join(bench.dir, 'home');
  const data = path.join(bench.dir, 'data');
  const shop = path.join(code, 'shop');
  expect(folderForClones([], data, home)).toBe(home);
  mkdirSync(path.join(home, 'Projects'), { recursive: true });
  expect(folderForClones([], data, home)).toBe(path.join(home, 'Projects'));
  expect(folderForClones([path.join(bench.dir, 'gone', 'a'), shop, path.join(data, 'b')], data, home)).toBe(code);
});
