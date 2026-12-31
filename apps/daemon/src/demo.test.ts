import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ACCOUNT_CHECK_MS, AUTO_MODEL } from '@orc/contracts';
import { startApp, type App } from './app.ts';
import { newKey, pairLocal, testPlatform, waitFor, type Browser } from './testing/bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let app: App | null = null;
let offset = 0;
const folders: string[] = [];
afterEach(async () => {
  await app?.stop();
  app = null;
  offset = 0;
  for (const folder of folders) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const newDataDir = () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'orc-demo-'));
  folders.push(dataDir);
  return dataDir;
};
const start = async (dataDir: string): Promise<Browser> => {
  app = await startApp(
    { port: 0, webPort: null, dataDir, demo: true, open: 'none', webDist: dataDir },
    { platform: testPlatform(dataDir), log: () => {}, clock: () => Date.now() + offset, lookEveryMs: 20 },
  );
  return pairLocal(app);
};
/** The first of the two sample projects. Their folder is deleted in the end even if a test fails. */
const sampleOf = async (browser: Browser) => {
  const { projects } = await browser.call('listProjects');
  expect(projects.map(({ name }) => name).sort()).toEqual(['Bike rental (demo)', 'Tea shop (demo)']);
  const { id, rootPath } = projects.find(({ name }) => name.startsWith('Tea'))!;
  const other = projects.find(({ name }) => name.startsWith('Bike'))!;
  folders.push(path.dirname(rootPath));
  return { id, rootPath, folder: path.dirname(rootPath), other: other.id };
};

it('starts filled and answers a message', async () => {
  const dataDir = newDataDir();
  const browser = await start(dataDir);
  const { id, rootPath, other } = await sampleOf(browser);
  expect(path.resolve(rootPath).startsWith(path.resolve(dataDir))).toBe(false);
  const accounts = async () => (await browser.call('listAccounts')).accounts.map(one => [one.id, one.status, one.identity, one.readings.map(({ usedPct }) => usedPct)]);
  const seeded = [
    ['demo-claude', 'ready', 'demo-claude@example.com', [41, 62]],
    ['demo-codex', 'ready', 'demo-codex@example.com', [86, 35]],
    ['demo-key', 'ready', 'demo-key@example.com', []],
  ];
  expect(await accounts()).toEqual(seeded);
  const { roles } = await browser.call('listRoles', { params: { id } });
  expect(roles.map(role => [role.name, role.bindings.length]).sort()).toEqual([['designer', 1], ['developer', 2], ['lead', 2], ['tester', 2]]);
  for (const { name, bindings } of roles) expect(bindings.every(({ model }) => model === (name === 'lead' ? null : AUTO_MODEL))).toBe(true);
  expect((await browser.call('listAccounts')).accounts.map(one => one.models.length)).toEqual([8, 5, 8]);
  const small = await browser.call('listRoles', { params: { id: other } });
  expect(small.roles.map(role => [role.name, role.bindings.length]).sort()).toEqual([['analyst', 1], ['backend', 1], ['frontend', 2], ['lead', 2]]);
  // One can be pushed, to a folder that goes with the sample. The other shows what is said without a remote.
  expect(await browser.call('getPush', { params: { id } })).toMatchObject({ problem: null, remote: { name: 'origin', branch: 'main' }, list: { count: 0 } });
  expect(await browser.call('getPush', { params: { id: other } })).toMatchObject({ problem: 'no_remote', remote: null });
  const setup = await browser.call('setup');
  expect(setup).toMatchObject({ demo: true, ready: true });
  // Pretended, whatever this computer has: one to update and one to install.
  expect(setup.programs.slice(1)).toMatchObject([{ name: 'claude', status: 'ok', source: 'own', offer: {} }, { name: 'codex', status: 'missing', offer: {} }]);

  await browser.call('sendMessage', { params: { id }, body: { idempotencyKey: newKey(), to: 'lead', body: 'Hello', mode: 'queue' } });
  const { store } = app!;
  await waitFor('the first text', () => store.read.events(0, 1000).some(event => event.type === 'turn.text'));
  await waitFor('its end', () => store.read.events(0, 1000).some(event => event.type === 'turn.ended'), 20_000);

  // A check asks the simulated provider, which has to say what the page shows already.
  offset = ACCOUNT_CHECK_MS + 1000;
  await waitFor('the daily check', () => store.read.accounts().every(({ checkedAt }) => (checkedAt ?? 0) > Date.now() + ACCOUNT_CHECK_MS / 2));
  expect((await accounts()).map(([, ...rest]) => rest.slice(0, 2))).toEqual(seeded.map(([, ...rest]) => rest.slice(0, 2)));
});

it('deletes the sample when it stops and makes a new one next time, with the accounts it had', async () => {
  const dataDir = newDataDir();
  const first = await sampleOf(await start(dataDir));
  await app!.stop();
  expect(existsSync(first.folder)).toBe(false);

  const browser = await start(dataDir);
  const second = await sampleOf(browser);
  expect(second.id).not.toBe(first.id);
  expect((await browser.call('listAccounts')).accounts).toHaveLength(3);
});

it('goes on with a sample that a crash has left, and never deletes a folder it did not make', async () => {
  const dataDir = newDataDir();
  const first = await sampleOf(await start(dataDir));
  // Kept aside during the stop, as if the process had died before it could clean up.
  const aside = `${first.folder}-aside`;
  folders.push(aside);
  // Windows refuses it while the brain still reads the folder with Git.
  await vi.waitFor(() => renameSync(first.folder, aside), { timeout: 30_000, interval: 100 });
  mkdirSync(first.folder);
  writeFileSync(path.join(first.folder, 'mine.txt'), 'Not from the demo');
  await app!.stop();
  expect(existsSync(path.join(first.folder, 'mine.txt'))).toBe(true);
  await rm(first.folder, { recursive: true });
  renameSync(aside, first.folder);
  const { ino } = lstatSync(first.folder);

  expect((await sampleOf(await start(dataDir))).id).toBe(first.id);
  await app!.stop();
  expect(lstatSync(first.folder).ino).toBe(ino);
});
