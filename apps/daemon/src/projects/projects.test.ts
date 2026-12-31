import { randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AUTO_MODEL, LEAD_ROLE, TEAM_TEMPLATE } from '@orc/contracts';
import type { Core } from '../core.ts';
import type { Visitor } from '../http/routes.ts';
import { makeRepo, startBench, testPlatform, waitFor, type Bench } from '../testing/bench.ts';
import { APP_FOLDER, holdsApp } from './ownFolder.ts';
import { createProjects } from './projects.ts';
import type { Tasks } from '../tasks/tasks.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
afterEach(async () => {
  await bench?.stop();
});

const add = async (name: string, copyTeamFrom?: string) => {
  const rootPath = path.join(bench.dir, name);
  await makeRepo(testPlatform(bench.dir), rootPath);
  return bench.browser.call('addProject', { body: { rootPath, ...(copyTeamFrom !== undefined && { copyTeamFrom }) } });
};
const rolesOf = async (id: string) => (await bench.browser.call('listRoles', { params: { id } })).roles;

it("starts with the standard team, or with a copy of another project's team and rules", async () => {
  bench = await startBench([]);
  const standard = await add('standard');
  expect((await rolesOf(standard.id)).map(({ name, title, bindings }) => [name, title, bindings]).sort()).toEqual(TEAM_TEMPLATE.map(({ name, title }) => [name, title, []]).sort());

  const { projectId, accountId } = bench;
  for (const [name, model] of [['writer', 'big'], ['editor', AUTO_MODEL]] as const) {
    await bench.browser.call('saveRole', { params: { id: projectId, name }, body: { title: name, access: 'write', instructions: 'Short words.', bindings: [{ accountId, rank: 0, model }] } });
  }
  const { name: writer, projectId: _id, ...role } = (await rolesOf(projectId)).find(({ name }) => name === 'writer')!;
  await bench.browser.call('saveRole', { params: { id: projectId, name: writer }, body: { ...role, reportsTo: 'owner', contacts: ['editor'] } });
  await bench.browser.call('saveRules', { params: { id: projectId }, body: { rules: 'Be kind.' } });
  const copy = await add('copy', projectId);
  const plain = (roles: Awaited<ReturnType<typeof rolesOf>>) => roles.map(({ projectId: _, ...role }) => role);
  expect(plain(await rolesOf(copy.id))).toEqual(plain(await rolesOf(projectId)));
  expect((await rolesOf(copy.id)).find(({ name }) => name === 'writer')).toMatchObject({ reportsTo: 'owner', contacts: ['editor'] });
  expect((await rolesOf(copy.id)).flatMap(({ bindings }) => bindings.map(({ model }) => model)).sort()).toEqual([AUTO_MODEL, 'big', null]);
  expect((await bench.browser.call('snapshot', { params: { id: copy.id } })).rules).toBe('Be kind.');
  // From then on each has its own.
  await bench.browser.call('saveRules', { params: { id: projectId }, body: { rules: 'Be quick.' } });
  expect(bench.app.store.read.project(copy.id)?.rules).toBe('Be kind.');
});

it('keeps the team of a project that is taken out and added again', async () => {
  bench = await startBench([]);
  const { id, rootPath } = await add('again');
  await bench.browser.call('deleteRole', { params: { id, name: 'designer' } });
  await bench.browser.call('removeProject', { params: { id } });
  const late = { params: { id }, body: { title: 'T', brief: 'From a page that is still open', acceptance: 'A', role: 'tester' } };
  await expect(bench.browser.call('createTask', late)).rejects.toThrow('not_found');
  const back = await bench.browser.call('addProject', { body: { rootPath } });
  expect(back.id).toBe(id);
  expect((await rolesOf(id)).map(({ name }) => name).sort()).toEqual(['developer', LEAD_ROLE, 'tester'].sort());
});

it('comes back with a new team that has roles it did not have before', async () => {
  bench = await startBench([{ name: 'hello', steps: [{ type: 'text', text: 'Hello' }] }]);
  const { projectId, accountId, repo } = bench;
  const assigned = { access: 'write' as const, instructions: 'Short words.', bindings: [{ accountId, rank: 0, model: null }] };
  const { id: source } = await add('source');
  await bench.browser.call('saveRole', { params: { id: source, name: 'writer' }, body: { ...assigned, title: 'Writer' } });
  await bench.browser.call('saveRole', { params: { id: source, name: LEAD_ROLE }, body: { ...assigned, title: 'Boss', access: 'read' } });
  // Its Manager has an open conversation, which has to hear of the change too.
  await bench.say('Hi');
  await waitFor('the turn', () => bench.events('turn.ended').length === 1);
  const session = bench.sessionId();
  await bench.browser.call('removeProject', { params: { id: projectId } });

  const back = await bench.browser.call('addProject', { body: { rootPath: repo, copyTeamFrom: source } });

  expect(back.id).toBe(projectId);
  expect((await rolesOf(projectId)).map(({ name }) => name)).toContain('writer');
  expect(bench.app.store.read.session(session)?.endedAt).not.toBeNull();
});

it('says whether a folder can be added, and adds nothing', async () => {
  bench = await startBench([]);
  const rootPath = path.join(bench.dir, 'shop');
  await makeRepo(testPlatform(bench.dir), rootPath);
  const inside = path.join(rootPath, 'src');
  mkdirSync(inside, { recursive: true });

  const found = await bench.browser.call('checkFolder', { body: { rootPath: inside } });
  expect([path.basename(found.rootPath), found.branch]).toEqual(['shop', 'main']);
  expect((await bench.browser.call('listProjects')).projects).toHaveLength(1);

  const refused = await bench.browser.ask('checkFolder', { body: { rootPath: bench.dir } });
  expect(refused.json.error.details.reason).toBe('no_repository');
  expect((await bench.browser.ask('checkFolder', { body: { rootPath: bench.repo } })).json.error.code).toBe('conflict');
});

it('replaces the team of a project, and keeps the accounts of roles that stay', async () => {
  bench = await startBench([{ name: 'hello', steps: [{ type: 'text', text: 'Hello' }] }]);
  const { projectId, accountId } = bench;
  const input = { access: 'write' as const, instructions: 'Old words.', bindings: [{ accountId, rank: 0, model: null }] };
  await bench.browser.call('saveRole', { params: { id: projectId, name: 'developer' }, body: { ...input, title: 'Developer' } });
  await bench.browser.call('saveRole', { params: { id: projectId, name: 'writer' }, body: { ...input, title: 'Writer' } });

  const lead = (await rolesOf(projectId)).find(({ name }) => name === LEAD_ROLE)!;
  const team = [
    { name: LEAD_ROLE, title: lead.title, access: lead.access, instructions: lead.instructions },
    { name: 'developer', title: 'Builder', access: 'write' as const, instructions: 'New words.' },
    { name: 'tester', title: 'Tester', access: 'write' as const, instructions: 'Tests.' },
  ];
  await bench.browser.call('replaceTeam', { params: { id: projectId }, body: { team } });

  const roles = await rolesOf(projectId);
  expect(roles.map(({ name }) => name).sort()).toEqual(['developer', LEAD_ROLE, 'tester'].sort());
  expect(roles.find(({ name }) => name === 'developer')).toMatchObject({ title: 'Builder', instructions: 'New words.', bindings: [{ accountId }] });
  expect(roles.find(({ name }) => name === 'tester')?.bindings).toEqual([]);
  expect(roles.find(({ name }) => name === LEAD_ROLE)?.bindings).toEqual(lead.bindings);
});

it('names ignored files that could be copied, and takes only paths inside the project', async () => {
  bench = await startBench([]);
  const params = { id: bench.projectId };
  writeFileSync(path.join(bench.repo, '.gitignore'), '.env\n');
  writeFileSync(path.join(bench.repo, '.env'), 'SECRET=1\n');
  expect((await bench.browser.call('copyFileCandidates', { params })).files).toEqual(['.env']);
  for (const file of ['../other/.env', 'C:\\Windows\\win.ini', '/etc/passwd', 'a/../../b']) {
    expect((await bench.browser.ask('setCopyFiles', { params, body: { files: [file] } })).status).toBe(400);
  }
  expect((await bench.browser.call('setCopyFiles', { params, body: { files: ['config\\local.json', '.env', '.env'] } })).copyFiles).toEqual(['config/local.json', '.env']);
});

it('adds the folder the app runs from only when the owner insists', async () => {
  // Made by the test and named in lower case, as somebody could type it.
  let own = '';
  bench = await startBench([], { overrides: { get appFolder() { return own; } } });
  own = path.join(bench.dir, 'minion', 'apps', 'daemon');
  await bench.restart();
  const rootPath = path.join(bench.dir, 'minion');
  await makeRepo(testPlatform(bench.dir), rootPath);
  mkdirSync(own, { recursive: true });

  const refused = await bench.browser.ask('addProject', { body: { rootPath: own } });
  expect(refused.json.error).toMatchObject({ code: 'rule_broken', details: { reason: 'runs_app' } });
  expect((await bench.browser.call('listProjects')).projects).toHaveLength(1);
  expect(await bench.browser.call('addProject', { body: { rootPath, acceptRunsApp: true } })).toMatchObject({ name: 'minion' });
  // A clone beside it is what the owner should use.
  expect(await add('minion-stable')).toMatchObject({ name: 'minion-stable' });
});

it('knows its own folder through a link, and no other', async () => {
  bench = await startBench([]);
  const inside = path.join(bench.dir, 'program', 'apps', 'daemon');
  mkdirSync(inside, { recursive: true });
  const link = path.join(bench.dir, 'link');
  symlinkSync(path.join(bench.dir, 'program'), link, 'junction');
  expect(holdsApp(link, inside)).toBe(true);
  expect(holdsApp(path.join(bench.dir, 'program'), path.join(link, 'apps', 'daemon'))).toBe(true);
  expect(holdsApp(path.join(bench.dir, 'program', 'apps', 'web'), inside)).toBe(false);
  expect(holdsApp(path.join(bench.dir, 'prog'), inside)).toBe(false);
  // The folder with this very source.
  expect(path.basename(APP_FOLDER)).toBe('daemon');
  expect(holdsApp(path.resolve(import.meta.dirname, '../../../..'), APP_FOLDER)).toBe(true);
});

it('lets a phone only make merging and pushing stricter', async () => {
  bench = await startBench([]);
  const core = { store: bench.app.store, clock: Date.now, newId: randomUUID } as unknown as Core;
  const update = createProjects(core, {} as never, {} as never, {} as never, { chooseReviewer: (w, id, leadReviews) => w.updateProject(id, { leadReviews }) } as Pick<Tasks, 'chooseReviewer'> as Tasks).handlers.updateProject!;
  const from = (arrivedAt: 'local' | 'remote', mergePolicy: 'manual' | 'lead') => update({ params: { id: bench.projectId }, body: { mergePolicy } } as never, { arrivedAt } as Visitor);
  await expect((async () => from('remote', 'lead'))()).rejects.toMatchObject({ code: 'forbidden' });
  expect(await from('local', 'lead')).toMatchObject({ mergePolicy: 'lead' });
  // The owner's own review is what keeps the work out of the project there, so only the PC gives that up.
  const review = (leadReviews: boolean) => (async () => update({ params: { id: bench.projectId }, body: { leadReviews } } as never, { arrivedAt: 'remote' } as Visitor))();
  expect(await review(false)).toMatchObject({ leadReviews: false });
  await expect(review(true)).rejects.toMatchObject({ code: 'forbidden' });
  expect(await from('remote', 'manual')).toMatchObject({ mergePolicy: 'manual' });
  expect(await review(true)).toMatchObject({ leadReviews: true });
  // The same for what goes online by itself.
  const push = async (arrivedAt: 'local' | 'remote', pushPolicy: 'ask' | 'auto') => update({ params: { id: bench.projectId }, body: { pushPolicy } } as never, { arrivedAt } as Visitor);
  await expect(push('remote', 'auto')).rejects.toMatchObject({ code: 'forbidden' });
  expect(await push('local', 'auto')).toMatchObject({ pushPolicy: 'auto' });
  expect(await push('remote', 'ask')).toMatchObject({ pushPolicy: 'ask' });
});

it('gives the Manager the rules of the project and of the repository, as committed', async () => {
  bench = await startBench([{ name: 'hello', steps: [{ type: 'text', text: 'Hello' }] }]);
  await bench.browser.call('saveRules', { params: { id: bench.projectId }, body: { rules: 'Owner rule.' } });
  writeFileSync(path.join(bench.repo, 'AGENTS.md'), 'Not committed.\n');
  await bench.say('Hi');
  await waitFor('the turn', () => bench.events('turn.ended').length === 1);
  const instructions = bench.fakes.claude.turns[0]?.request.instructions ?? '';
  expect(instructions).toContain('Owner rule.');
  expect(instructions).not.toContain('Not committed.');
});
