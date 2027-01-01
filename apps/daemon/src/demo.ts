import { existsSync, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APP_NAME, APP_SLUG, AUTO_MODEL, LEAD_ROLE, OrcError, TEAM_TEMPLATE, type NewAccount, type ProviderId, type QuotaWindow, type RoleBinding, type RoleTemplate } from '@orc/contracts';
import { createFakeProvider, demoScripts, sampleModels, type FakeProvider } from '@orc/provider-fake';
import type { Core } from './core.ts';
import { emitAccount, emitRoles } from './emit.ts';
import { needProgram } from './machine/setup.ts';
import type { Projects } from './projects/projects.ts';
import { createDangerCheck } from './turns/danger.ts';

export interface Demo {
  /** Simulated agents for both providers. No program is started and no account is used. */
  providers: Record<ProviderId, FakeProvider>;
  /** Adds what is missing: accounts in different states of use, and two sample projects with different teams. */
  fill(projects: Pick<Projects, 'add'>): Promise<void>;
  /** Deletes the folder of the sample projects if this process made it. */
  removeSample(): Promise<void>;
}

const TEA_SHOP = {
  'README.md': '# Tea shop\n\nA small sample project for trying out MINION. Nothing in it matters.\n\nTODO: opening hours\n',
  'package.json': `${JSON.stringify({ name: 'tea-shop', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'src/prices.js': 'export const total = items => items.reduce((sum, item) => sum + item.price * item.count, 0);\n',
  'src/prices.test.js':
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from './prices.js';\n\n" +
    "test('adds up a basket', () => assert.equal(total([{ price: 3, count: 2 }, { price: 1, count: 1 }]), 7));\n",
};

const BIKE_RENTAL = {
  'README.md': '# Bike rental\n\nA second small sample project, with a team of its own.\n',
  'package.json': `${JSON.stringify({ name: 'bike-rental', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'src/days.js': 'export const days = (from, to) => Math.max(1, Math.ceil((to - from) / 86_400_000));\n',
};

/** Nobody designs first here, so that two workers of two providers start side by side. */
const SMALL_TEAM: readonly RoleTemplate[] = [
  { name: LEAD_ROLE, title: 'Manager', access: 'read', instructions: "Turn the owner's goal into a few small tasks that can run side by side, and tell the owner in plain words how it goes." },
  { name: 'analyst', title: 'Analyst', access: 'read', instructions: 'You read the project and report what you found. Say what is certain and what is a guess.' },
  { name: 'backend', title: 'Backend', access: 'write', instructions: 'You own the data and what the pages show. Keep every export small and documented by its name.' },
  { name: 'frontend', title: 'Frontend', access: 'write', instructions: 'You build what people see. It has to work by keyboard and on a phone.' },
];

interface Sample {
  /** Of its repository. Also tells later runs which one it is. */
  folder: string;
  name: string;
  files: Record<string, string>;
  team: readonly RoleTemplate[];
  /** By role, the one to use first in front. */
  accounts: Record<string, string[]>;
  /** It has a remote in a folder beside it, for trying out a push without the internet. */
  hasRemote: boolean;
}

/** Both providers work at once in each project, and some roles have a second account to fall back on. */
const SAMPLES: readonly Sample[] = [
  {
    folder: 'tea-shop',
    name: 'Tea shop (demo)',
    files: TEA_SHOP,
    team: TEAM_TEMPLATE,
    accounts: { [LEAD_ROLE]: ['demo-claude', 'demo-codex'], designer: ['demo-claude'], developer: ['demo-codex', 'demo-key'], tester: ['demo-codex', 'demo-claude'] },
    hasRemote: true,
  },
  {
    folder: 'bike-rental',
    name: 'Bike rental (demo)',
    files: BIKE_RENTAL,
    team: SMALL_TEAM,
    accounts: { [LEAD_ROLE]: ['demo-codex', 'demo-claude'], analyst: ['demo-claude'], backend: ['demo-codex'], frontend: ['demo-claude', 'demo-key'] },
    hasRemote: false,
  },
];

/** In the temp folder, because it is thrown away. */
const FOLDER_PREFIX = `${APP_SLUG}-demo-`;
const sampleAt = (rootPath: string): Sample | undefined =>
  path.basename(path.dirname(rootPath)).startsWith(FOLDER_PREFIX) ? SAMPLES.find(({ folder }) => folder === path.basename(rootPath)) : undefined;

const makeRepository = async (core: Core, folder: string, files: Sample['files'], remote: string | null): Promise<void> => {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(folder, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  const { path: exe } = await needProgram(core, 'git');
  // Nothing of the owner's own Git settings: no signing key, hook or template. Git for Windows knows /dev/null too, but not NUL.
  const env = core.platform.minimalEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' });
  const who = ['-c', `user.name=${APP_NAME}`, '-c', `user.email=${APP_SLUG}@localhost`];
  const toRemote = remote === null ? [] : [['init', '--quiet', '--bare', '-b', 'main', remote], ['remote', 'add', 'origin', remote], ['push', '--quiet', '-u', 'origin', 'main']];
  for (const args of [['init', '--quiet', '-b', 'main'], ['add', '--all'], [...who, 'commit', '--quiet', '-m', 'Sample project'], ...toRemote]) {
    const { code, stderr, error } = await core.platform.exec(exe, args, { cwd: folder, env, timeoutMs: 30_000 });
    if (code !== 0) throw new OrcError('unavailable', `The sample project could not be made: ${error ?? stderr}`);
  }
};

const HOUR = 3_600_000;

interface Seed {
  id: string;
  alias: string;
  provider: ProviderId;
  rest?: Partial<NewAccount>;
  plan: string | null;
  windows: QuotaWindow[];
}

const seedsAt = (now: number): Seed[] => {
  const window = (label: string, minutes: number, usedPct: number, inHours: number): QuotaWindow => ({ label, minutes, usedPct, resetsAt: now + inHours * HOUR, model: null });
  return [
    { id: 'demo-claude', alias: 'Claude (demo)', provider: 'claude', plan: 'Demo', windows: [window('5h', 300, 41, 3), window('weekly', 10_080, 62, 80)] },
    { id: 'demo-codex', alias: 'Codex (demo)', provider: 'codex', plan: 'Demo', windows: [window('5h', 300, 86, 1.5), window('weekly', 10_080, 35, 120)] },
    { id: 'demo-key', alias: 'Claude key (demo)', provider: 'claude', rest: { auth: 'api_key', monthlyBudgetUsd: 20 }, plan: null, windows: [] },
  ];
};

export const createDemo = (core: Core): Demo => {
  const { store, clock, log, platform, dataDir } = core;
  const checkCommand = createDangerCheck(core);
  const make = (provider: ProviderId) => createFakeProvider({ provider, scripts: demoScripts(), checkCommand, clock, log, signedInByDefault: true });
  const providers = { claude: make('claude'), codex: make('codex') };
  /** The folder this process made, with what tells it from another one that has its name later. */
  let made: { folder: string; dev: number; ino: number } | null = null;

  const makeFolder = async (): Promise<string> => {
    const folder = await mkdtemp(path.join(tmpdir(), FOLDER_PREFIX));
    const { dev, ino } = lstatSync(folder);
    made = { folder, dev, ino };
    return folder;
  };

  const addSample = async (projects: Pick<Projects, 'add'>, parent: string, { folder, name, files, team, accounts, hasRemote }: Sample): Promise<void> => {
    const rootPath = path.join(parent, folder);
    await makeRepository(core, rootPath, files, hasRemote ? path.join(parent, 'remotes', `${folder}.git`) : null);
    const { id: projectId } = await projects.add({ rootPath, name });
    store.tx(w => {
      for (const role of w.roles(projectId)) if (!team.some(({ name: kept }) => kept === role.name)) w.deleteRole(projectId, role.name);
      for (const { name: role, ...template } of team) {
        const model = role === LEAD_ROLE ? null : AUTO_MODEL;
        const bindings = (accounts[role] ?? []).filter(id => w.account(id)?.removedAt === null).map((accountId, rank): RoleBinding => ({ accountId, rank, model }));
        w.saveRole(projectId, role, { ...template, bindings });
      }
      emitRoles(w, projectId, clock());
    });
  };

  const fillAccounts = (): void => {
    const now = clock();
    const isEmpty = store.read.accounts().length === 0;
    for (const { id, alias, provider, rest, plan, windows } of seedsAt(now)) {
      const identity = `${id}@example.com`;
      // The simulated provider has to say the same whenever the account is checked.
      providers[provider].setIdentity(id, { label: identity, plan, expiresAt: null });
      providers[provider].setQuota(id, windows);
      if (!isEmpty) continue;
      store.tx(w => {
        w.createAccount({
          id,
          alias,
          provider,
          auth: 'subscription',
          homeDir: path.join(dataDir, 'accounts', id),
          sandbox: provider === 'codex' ? 'ready' : 'not_applicable',
          createdAt: now,
          ...rest,
        });
        w.updateAccount(id, { status: 'ready', identity, plan, checkedAt: now, models: [...sampleModels[provider]] });
        w.saveQuota(id, windows.map(window => ({ ...window, observedAt: now, source: 'demo' })));
        emitAccount(w, id, now);
      });
    }
  };

  return {
    providers,
    fill: async projects => {
      fillAccounts();
      const samples = store.read.projects().filter(project => sampleAt(project.rootPath));
      // An orderly stop deletes the folder. After a crash it is still there, and the demo goes on with what it has.
      const gone = samples.filter(project => !existsSync(project.rootPath));
      store.tx(w => {
        for (const { id } of gone) {
          w.archiveProject(id, clock());
          w.emit({ type: 'project.removed', payload: { projectId: id }, projectId: id, at: clock() });
        }
      });
      if (samples.length > gone.length) return;

      const folder = await makeFolder();
      for (const sample of SAMPLES) await addSample(projects, folder, sample);
    },
    removeSample: async () => {
      if (!made) return;
      const now = lstatSync(made.folder, { throwIfNoEntry: false });
      // Somebody deleted it, and what has its name now isn't ours.
      if (!now?.isDirectory() || now.dev !== made.dev || now.ino !== made.ino) return;
      await platform.removeDir(made.folder, path.dirname(made.folder));
      made = null;
    },
  };
};
