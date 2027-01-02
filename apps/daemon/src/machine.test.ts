import { tmpdir } from 'node:os';
import path from 'node:path';
import type { InstallPhase, InstallResult } from '@orc/contracts';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { GB, makeRepo, startBench, testPlatform, waitFor, type Bench } from './testing/bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
const real = testPlatform(tmpdir());
let awake = 0;
let ramFree = 16 * GB;
/** Programs that count as installed, by path. */
const found = new Set<string>();
/** An install that goes on until the test ends it. `own` is the version of Claude Code that counts as installed. */
const pretend = {
  own: null as string | null,
  report: (_phase: InstallPhase, _bytes: number): void => {},
  end: (_result: InstallResult): void => {},
};

beforeAll(async () => {
  bench = await startBench([{ name: 'hang', steps: [{ type: 'text', text: 'Hm' }, { type: 'hang' }] }], {
    platform: {
      findProgram: async (name, chosen) => {
        // Never the ones of this computer.
        if (name === 'claude' || name === 'codex') return name === 'claude' && pretend.own ? { path: 'claude', version: pretend.own, source: 'own' } : null;
        return chosen && found.has(chosen) ? { path: chosen, version: '1.0.0', source: 'setting' } : real.findProgram(name, chosen);
      },
      programPackage: () => ({ version: '3.0.0', downloadBytes: 100 }),
      installProgram: (_name, { signal, onProgress }) =>
        new Promise(resolve => {
          Object.assign(pretend, { report: onProgress, end: resolve });
          signal.addEventListener('abort', () => resolve({ ok: false, problem: 'failed', detail: null }));
        }),
      removeProgram: async () => void (pretend.own = null),
      keepAwake: () => {
        awake++;
        return () => void awake--;
      },
      resources: async () => ({ cpuPct: 5, ramTotal: 32 * GB, ramFree, ramOurs: 0, diskFree: 500 * GB, diskTotal: 1000 * GB }),
    },
  });
});
afterAll(() => bench?.stop());

it('reports the machine, the programs and the settings', async () => {
  expect(await bench.browser.call('system')).toMatchObject({ cpuPct: 5, ramTotal: 32 * GB, resourceBlock: null, computerName: expect.any(String) });
  const { programs, hasAccount, hasProject, system } = await bench.browser.call('setup');
  expect(programs.find(program => program.name === 'git')).toMatchObject({ status: 'ok', path: expect.any(String) });
  expect([hasAccount, hasProject]).toEqual([true, true]);
  expect(system).toBe(real.system);

  const before = await bench.browser.call('getSettings');
  const after = await bench.browser.call('updateSettings', { body: { keepAwake: !before.general.keepAwake } });
  expect(after).toEqual({ ...before, general: { ...before.general, keepAwake: !before.general.keepAwake } });
  expect(bench.events('settings.updated')).toMatchObject([{ payload: { settings: after } }]);
  await bench.browser.call('updateSettings', { body: { keepAwake: true } });
  expect(await bench.browser.ask('updateMachineSettings', { body: { programs: { git: path.join(bench.dir, 'no-git') } } })).toMatchObject({ status: 400 });
});

it('changes how many Managers may work, and where Tailscale is', async () => {
  const slots = async () => (await bench.browser.call('system')).slots.lead.total;
  const before = await slots();
  await bench.browser.call('updateSettings', { body: { leadSlots: 4 } });
  expect([before, await slots()]).toEqual([2, 4]);
  await bench.browser.call('updateSettings', { body: { leadSlots: 2 } });

  const tailscale = path.join(bench.dir, 'tailscale');
  const choose = (chosen: string | null) => bench.browser.ask('updateMachineSettings', { body: { programs: { tailscale: chosen } } });
  expect((await choose(tailscale)).json.error.code).toBe('invalid');
  found.add(tailscale);
  expect((await choose(tailscale)).json.machine.programs).toMatchObject({ tailscale, git: null });
  expect((await choose(null)).json.machine.programs.tailscale).toBeNull();
  // It has checks of its own that this route doesn't make.
  expect((await bench.browser.ask('updateMachineSettings', { body: { phoneAccess: true } })).json.error.code).toBe('invalid');
  expect((await bench.browser.call('getSettings')).machine.phoneAccess).toBe(false);
});

it('keeps the computer awake only while an agent works and the setting is on', async () => {
  expect(awake).toBe(0);
  await bench.say('Go');
  await waitFor('the turn', () => bench.events('turn.text').length > 0);
  expect(awake).toBe(1);
  await bench.browser.call('updateSettings', { body: { keepAwake: false } });
  await waitFor('sleep to be allowed', () => awake === 0);
  await bench.browser.call('updateSettings', { body: { keepAwake: true } });
  await waitFor('sleep to be held off', () => awake === 1);
  // Its project can't be removed meanwhile.
  expect(await bench.browser.ask('removeProject', { params: { id: bench.projectId } })).toMatchObject({ status: 409, json: { error: { code: 'busy' } } });
  await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } });
  await waitFor('sleep to be allowed', () => awake === 0);
});

it('adds, renames and removes projects', async () => {
  const repo = path.join(bench.dir, 'second');
  await makeRepo(testPlatform(bench.dir), repo, { 'minion.json': '{"gates": 1}' });
  const added = await bench.browser.call('addProject', { body: { rootPath: repo } });
  expect(added).toMatchObject({ name: 'second', baseBranch: 'main', config: { found: true, error: expect.stringContaining('gates') } });

  const add = (rootPath: string) => bench.browser.ask('addProject', { body: { rootPath } });
  expect((await add(repo)).json.error.code).toBe('conflict');
  const refused = (await add(bench.dir)).json.error;
  expect(refused).toMatchObject({ code: 'rule_broken', details: { reason: 'no_repository', repositories: expect.arrayContaining([repo]) } });
  const wrongBranch = await bench.browser.ask('addProject', { body: { rootPath: repo, baseBranch: 'nowhere' } });
  expect(wrongBranch.json.error).toMatchObject({ code: 'invalid', details: { reason: 'no_branch' } });
  expect((await add('relative')).json.error.code).toBe('invalid');
  expect((await add(path.join(bench.dir, 'nowhere'))).json.error.code).toBe('not_found');

  const params = { id: added.id };
  expect(await bench.browser.call('updateProject', { params, body: { name: 'Second' } })).toMatchObject({ name: 'Second' });
  expect(await bench.browser.call('setApprovalMode', { params, body: { mode: 'auto' } })).toMatchObject({ approvalMode: 'auto' });
  await bench.browser.call('removeProject', { params });
  expect((await bench.browser.call('listProjects')).projects.map(({ id }) => id)).toEqual([bench.projectId]);
  expect((await bench.browser.ask('getProject', { params })).status).toBe(404);
});

it('starts nobody while the memory is nearly full', async () => {
  // The first reading is taken at start.
  ramFree = 0.2 * GB;
  await bench.restart();
  await bench.say('Go on');
  await waitFor('the reason', () => bench.app.store.read.project(bench.projectId)?.leadWait[0]?.code === 'resources');
  expect((await bench.browser.call('system')).resourceBlock).not.toBeNull();
});

it('installs the program of an agent, one at a time, and removes it again', async () => {
  const { browser } = bench;
  const agent = async () => (await browser.call('setup')).programs.find(({ name }) => name === 'claude')!;
  const state = async () => (await browser.call('getInstall')).install;
  const until = async (wanted: string) => {
    for (;;) {
      const now = await state();
      if (now?.state === wanted) return now;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  expect(await agent()).toMatchObject({ status: 'missing', offer: { version: '3.0.0', downloadBytes: 100 } });

  const first = await browser.call('startInstall', { body: { name: 'claude' } });
  expect(first).toMatchObject({ name: 'claude', version: '3.0.0', state: 'installing', totalBytes: 100 });
  expect((await browser.ask('startInstall', { body: { name: 'codex' } })).json.error.code).toBe('busy');
  expect((await browser.ask('removeProgram', { params: { name: 'claude' } })).json.error.code).toBe('busy');
  pretend.report('downloading', 40);
  expect(await state()).toMatchObject({ phase: 'downloading', receivedBytes: 40 });

  // Stopped: gone without a trace.
  await browser.call('stopInstall', { params: { id: first.id } });
  expect(await state()).toBeNull();

  await browser.call('startInstall', { body: { name: 'claude' } });
  pretend.end({ ok: false, problem: 'unreachable', detail: 'offline' });
  expect(await until('failed')).toMatchObject({ problem: 'unreachable' });

  // A failed one is no obstacle.
  await browser.call('startInstall', { body: { name: 'claude' } });
  pretend.own = '3.0.0';
  pretend.end({ ok: true });
  await until('done');
  expect(await agent()).toMatchObject({ status: 'ok', source: 'own', version: '3.0.0', offer: null });

  pretend.own = '2.9.0';
  expect(await agent()).toMatchObject({ status: 'ok', offer: { version: '3.0.0' } });

  await browser.call('removeProgram', { params: { name: 'claude' } });
  expect(await agent()).toMatchObject({ status: 'missing' });

  // Git too, which only counts as wanted where there is none.
  expect((await browser.call('setup')).programs.find(({ name }) => name === 'git')).toMatchObject({ status: 'ok', offer: null });
  await browser.call('startInstall', { body: { name: 'git' } });
  pretend.end({ ok: true });
  expect(await until('done')).toMatchObject({ name: 'git' });
});
