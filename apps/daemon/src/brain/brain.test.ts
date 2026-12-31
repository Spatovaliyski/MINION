import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { routes, type BrainFile, type Id, type Store, type TaskCore } from '@orc/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '../testing/bench.ts';
import { createBench, type BenchOptions, type BrainBench, type Change } from './testing/bench.ts';

// Each run starts several Git processes, which is slow while other test suites run.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: BrainBench;
const open = async (options?: BenchOptions) => (bench = await createBench(options));
afterEach(() => bench.stop());

const headOf = (repo: string) => bench.git(repo, 'rev-parse', 'refs/heads/main');
const addIndexed = async (name: string, files: Change) => {
  const project = await bench.add(name, files);
  await bench.indexed(project.id, await headOf(project.rootPath));
  return project;
};
const paths = (id: Id, query: string) => bench.brain.search(id, query).map(hit => hit.path);
const words = (id: Id) => bench.store.read.brainEntries(id).map(({ path }) => path);
const graphOf = async (id: Id) => {
  const answer = await bench.brain.handlers.projectGraph!({ params: { id } } as never, {} as never);
  return routes.projectGraph.response.parse(answer);
};
const nodeOf = async (id: Id, node: string) =>
  routes.brainNode.response.parse(await bench.brain.handlers.brainNode!({ params: { id, node } } as never, {} as never));
const reindex = (id: Id) => bench.brain.handlers.reindex!({ params: { id } } as never, {} as never);

const SHOP: Change = {
  'README.md': '# Tea shop\n\nSells tea.\n',
  'src/cart/total.ts': 'export function cartTotal(items: number[]) { return items.length; }\n',
  'src/cart/item.ts': 'export interface CartItem { price: number }\n',
  'src/pay/pay.ts': "import { cartTotal } from '../cart/total';\nexport class Payment { charge() { return cartTotal([]); } }\n",
  'skills/cart/SKILL.md': '---\nname: Cart rules\ndescription: How the cart works\nglobs: src/cart/**\n---\n# Rules\n',
};

it('indexes a new project as committed and answers graph, details and search', async () => {
  await open();
  const { id, rootPath } = await bench.add('shop', { ...SHOP, 'docs/linked.md': { link: '../../outside.md' } });
  writeFileSync(path.join(rootPath, 'draft.md'), '# Unfinished thought\n');
  const status = await bench.indexed(id, await headOf(rootPath));
  expect(status).toEqual({ state: 'ready', sha: await headOf(rootPath), indexedAt: bench.now, error: null, problems: [], manual: 'missing' });
  expect(bench.states(id)).toEqual(['indexing', 'ready']);
  expect(words(id)).toEqual(['README.md', 'skills/cart/SKILL.md', 'src/cart/item.ts', 'src/cart/total.ts', 'src/pay/pay.ts']);

  expect(bench.brain.search(id, 'where is the cart total')[0]).toEqual({ path: 'src/cart/total.ts', matches: [{ text: 'cartTotal', line: 1 }] });
  expect(paths(id, 'unfinished')).toEqual([]);
  expect(bench.brain.hits(id, 'Payment')).toContain('src/pay/pay.ts');
  expect(await bench.brain.handlers.searchProject!({ params: { id }, query: { q: 'CartItem', limit: 1 } } as never, {} as never)).toEqual({
    hits: [{ path: 'src/cart/item.ts', matches: [{ text: 'CartItem', line: 1 }] }],
  });

  const { graph } = await graphOf(id);
  expect(graph!.counts).toMatchObject({ files: 5, skills: 1 });
  const skill = graph!.nodes.find(node => node.kind === 'skill')!;
  const details = await nodeOf(id, skill.id);
  expect(details).toMatchObject({ node: { label: 'Cart rules' }, files: ['skills/cart/SKILL.md'], taskIds: [] });
  expect(details.related).toHaveLength(1);
  expect((await nodeOf(id, details.related[0]!)).related).toContain(skill.id);
  await expect(nodeOf(id, 'root')).rejects.toMatchObject({ code: 'not_found' });
  expect((await bench.brain.model(id))!.summary).toMatchObject({ name: 'shop', files: 5 });
});

it('says whether there is a manual, also for an index that an earlier version made', async () => {
  await open();
  const { id, rootPath } = await addIndexed('p', { 'README.md': '# Plans\n' });
  expect(bench.status(id).manual).toBe('no_code');
  await bench.commit(rootPath, { 'index.html': '<p>Tea</p>', 'docs/AGENTS.md': '# Of a folder\n' });
  await reindex(id);
  await bench.indexed(id, await headOf(rootPath));
  expect(bench.status(id).manual).toBe('missing');
  await bench.commit(rootPath, { 'CLAUDE.md': '# Rules\n' });
  await reindex(id);
  const { manual, ...earlier } = await bench.indexed(id, await headOf(rootPath));
  expect(manual).toBe('written');

  bench.store.tx(w => w.saveBrainStatus(id, earlier));
  await bench.restart();
  await waitFor('the index to be made again', () => bench.status(id).manual === 'written', 60_000);
});

it('knows only the path of a file that looks like a secret', async () => {
  await open();
  const { id, rootPath } = await addIndexed('p', { 'secrets.md': '# hunter2\n', '.env.md': '# TOKEN\n', 'a.md': '# Open\n' });
  const secret = [await bench.git(rootPath, 'rev-parse', 'main:secrets.md'), await bench.git(rootPath, 'rev-parse', 'main:.env.md')];
  expect(bench.reads.filter(blob => secret.includes(blob))).toEqual([]);
  expect(paths(id, 'hunter2 token')).toEqual([]);
  expect(paths(id, 'secrets')).toEqual(['secrets.md']);
  expect(JSON.stringify(bench.store.read.brainEntries(id))).not.toMatch(/hunter2|TOKEN/);
});

it('reads only what is new after a merge, and forgets renamed and deleted files', async () => {
  await open();
  const { id, rootPath } = await addIndexed('shop', SHOP);
  bench.reads.length = 0;
  const sha = await bench.commit(rootPath, {
    'src/cart/total.ts': null,
    'src/cart/sum.ts': SHOP['src/cart/total.ts']!,
    'src/cart/item.ts': null,
    'src/pay/pay.ts': 'export class Refund {}\n',
  });
  await mergeTask(id, 't1', sha, sha);
  await bench.indexed(id, sha);
  expect(bench.reads).toHaveLength(2);
  expect(words(id)).toEqual(['README.md', 'skills/cart/SKILL.md', 'src/cart/sum.ts', 'src/pay/pay.ts']);
  expect(paths(id, 'CartItem Payment').filter(name => name.includes('item') || name.includes('total'))).toEqual([]);
  expect(paths(id, 'cartTotal')).toEqual(['src/cart/sum.ts', 'skills/cart/SKILL.md']);
  expect((await graphOf(id)).graph!.counts.files).toBe(4);
});

it('follows a base branch that was moved by force, once a minute and when a session starts', async () => {
  await open();
  const { id, rootPath } = await addIndexed('p', { 'old.md': '# Old\n' });
  bench.brain.hits(id, 'old');
  const other = await bench.commit(rootPath, { 'new.md': '# New\n' }, { from: null });
  const before = bench.heads();
  bench.now += 30_000;
  for (let i = 0; i < 5; i++) bench.brain.hits(id, 'old');
  expect(bench.heads()).toBeLessThanOrEqual(before + 1);
  bench.now += 61_000;
  bench.brain.hits(id, 'old');
  await bench.indexed(id, other);
  expect(words(id)).toEqual(['new.md']);

  const next = await bench.commit(rootPath, { 'more.md': '# More\n' });
  startSession(id);
  await bench.indexed(id, next);
  // Nothing has moved since.
  const runs = bench.states(id).length;
  bench.now += 61_000;
  await bench.brain.model(id);
  await waitFor('the check', () => bench.heads() >= before + 3);
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(bench.states(id)).toHaveLength(runs);
});

it('uses the features file, says what is wrong with a broken one, and keeps both over a restart', async () => {
  await open();
  const { id, rootPath } = await addIndexed('shop', {
    ...SHOP,
    'minion.features.json': JSON.stringify({ features: [{ name: 'Checkout', globs: ['src/**'], description: 'Cart to payment' }] }),
  });
  const labels = async () => (await graphOf(id)).graph!.nodes.filter(node => node.kind === 'feature').map(node => node.label);
  expect(await labels()).toEqual(['Checkout']);
  await bench.restart();
  expect(await labels()).toEqual(['Checkout']);

  const broken = await bench.commit(rootPath, { 'minion.features.json': '{ "features": [' });
  reindex(id);
  const status = await bench.indexed(id, broken);
  expect(status).toMatchObject({ state: 'ready', problems: ['minion.features.json: not valid JSON'] });
  const detected = await labels();
  expect(detected).not.toContain('Checkout');
  await bench.restart();
  expect(await labels()).toEqual(detected);
});

it('drops everything when a project is removed during a run, and indexes it again when it comes back', async () => {
  let reached = () => {};
  let go = () => {};
  let gate = Promise.resolve();
  const block = () => {
    gate = new Promise(resolve => (go = resolve));
    return new Promise<void>(resolve => (reached = resolve));
  };
  const lines: string[] = [];
  await open({ committed: real => ({ ...real, list: async (...args) => (reached(), await gate, real.list(...args)) }), log: (_level, message) => void lines.push(message) });
  let reading = block();
  const { id, rootPath } = await bench.add('shop', SHOP);
  await reading;
  bench.remove(id);
  go();
  await new Promise(resolve => setTimeout(resolve, 500));
  expect(bench.status(id).state).toBe('never');
  expect(bench.store.read.brainEntries(id)).toEqual([]);
  expect(lines).toEqual([]);
  expect(() => bench.brain.search(id, 'cart')).toThrow('does not exist');
  await expect(bench.brain.model(id)).rejects.toMatchObject({ code: 'not_found' });

  reading = block();
  expect(bench.addAgain(rootPath).id).toBe(id);
  await reading;
  bench.remove(id);
  bench.addAgain(rootPath);
  go();
  await bench.indexed(id, await headOf(rootPath));
  expect((await graphOf(id)).graph!.counts.files).toBe(5);
  expect(lines).toEqual(['Indexed shop']);
});

it('stops writing when a project is removed between two batches', async () => {
  const lines: string[] = [];
  let batches = 0;
  await open({
    store: real => ({
      ...real,
      tx: fn =>
        real.tx(w =>
          fn({
            ...w,
            saveBrainFiles: (id, change) => {
              if (batches++ === 0) setImmediate(() => bench.remove(id));
              w.saveBrainFiles(id, change);
            },
          }),
        ),
    }),
    log: (_level, message) => void lines.push(message),
  });
  const { id } = await bench.add('p', Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`n${i}.md`, `# Note ${i}\n`])));
  await waitFor('the first batch', () => batches > 0);
  await new Promise(resolve => setTimeout(resolve, 500));
  expect(batches).toBeLessThanOrEqual(100);
  expect(bench.store.read.brainEntries(id)).toEqual([]);
  expect(lines).toEqual([]);
});

it('keeps the last good index when Git fails, and tries the same commit again only later', async () => {
  let isBroken = false;
  await open({
    committed: real => ({
      ...real,
      open: async repo => {
        const reader = await real.open(repo);
        return { ...reader, read: async (...args) => { if (isBroken) throw new Error('pipe broke'); return reader.read(...args); } };
      },
    }),
  });
  const { id, rootPath } = await addIndexed('shop', SHOP);
  const good = bench.status(id);
  isBroken = true;
  const sha = await bench.commit(rootPath, { 'src/pay/pay.ts': 'export class Refund {}\n' });
  bench.now += 61_000;
  bench.brain.hits(id, 'x');
  await waitFor('the failure', () => bench.status(id).state === 'failed');
  expect(bench.status(id)).toMatchObject({ sha: good.sha, indexedAt: good.indexedAt, error: expect.stringContaining('unexpected') });
  expect(paths(id, 'Payment')).toEqual(['src/pay/pay.ts']);
  expect((await graphOf(id)).graph!.counts.files).toBe(5);

  isBroken = false;
  const runs = bench.states(id).length;
  bench.now += 61_000;
  const heads = bench.heads();
  bench.brain.hits(id, 'x');
  await waitFor('the check', () => bench.heads() > heads);
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(bench.states(id)).toHaveLength(runs);
  bench.now += 10 * 60_000;
  bench.brain.hits(id, 'x');
  expect(await bench.indexed(id, sha)).toMatchObject({ state: 'ready', error: null });
  expect(paths(id, 'Refund')).toEqual(['src/pay/pay.ts']);
});

it('says why a project without its base branch has no index', async () => {
  await open();
  const { id, rootPath } = await addIndexed('p', { 'a.md': '# A\n' });
  await bench.git(rootPath, 'update-ref', '-d', 'refs/heads/main');
  reindex(id);
  await waitFor('the failure', () => bench.status(id).state === 'failed');
  expect(bench.status(id).error).toBe('There is no commit at main');
  expect(paths(id, 'a')).toEqual(['a.md']);
});

it('finishes after a restart what a stop or a crash cut off', async () => {
  let isSlow = true;
  await open({
    committed: real => ({
      ...real,
      open: async repo => {
        const reader = await real.open(repo);
        return { ...reader, read: async (...args) => { if (isSlow) await new Promise(resolve => setTimeout(resolve, 100)); return reader.read(...args); } };
      },
    }),
  });
  const { id, rootPath } = await bench.add('shop', SHOP);
  await waitFor('the run', () => bench.status(id).state === 'indexing');
  expect(() => bench.brain.search(id, 'cart')).toThrow('has not been indexed yet');
  expect(bench.brain.hits(id, 'cart')).toEqual([]);
  expect(await graphOf(id)).toMatchObject({ status: { state: 'indexing', sha: null }, graph: null });
  await bench.brain.stop();
  expect(bench.status(id)).toMatchObject({ state: 'indexing', sha: null });
  isSlow = false;
  await bench.restart();
  await bench.indexed(id, await headOf(rootPath));
  expect(paths(id, 'cartTotal')[0]).toBe('src/cart/total.ts');
});

it('indexes one project at a time, the newest request first, and joins repeated ones', async () => {
  const active: string[] = [];
  let most = 0;
  const order: string[] = [];
  await open({
    committed: real => ({
      ...real,
      list: async (repo, sha) => {
        active.push(repo);
        order.push(path.basename(repo));
        most = Math.max(most, active.length);
        await new Promise(resolve => setTimeout(resolve, 150));
        active.pop();
        return real.list(repo, sha);
      },
    }),
  });
  const a = await addIndexed('a', { 'a.md': '# A\n' });
  const b = await addIndexed('b', { 'b.md': '# B\n' });
  const c = await addIndexed('c', { 'c.md': '# C\n' });
  order.length = 0;
  reindex(a.id);
  reindex(b.id);
  reindex(c.id);
  for (let i = 0; i < 5; i++) reindex(a.id);
  await waitFor('all runs', () => order.length >= 4 && [a, b, c].every(({ id }) => bench.status(id).state === 'ready'), 30_000);
  expect(order).toEqual(['a', 'a', 'c', 'b']);
  expect(most).toBe(1);
});

it('makes entries of an older version of the app again', async () => {
  await open();
  const { id, rootPath } = await addIndexed('p', { 'a.md': '# A\n' });
  await bench.brain.stop();
  bench.store.tx(w => w.saveBrainFiles(id, { changed: [{ path: 'a.md', entry: { path: 'a.md', version: 0 }, words: { path: 'a', symbols: '', headings: '' } }], removed: [] }));
  await bench.restart();
  expect(bench.brain.hits(id, 'a')).toEqual([]);
  expect(await bench.brain.model(id)).toBeNull();
  await bench.indexed(id, await headOf(rootPath));
  expect((await bench.brain.model(id))!.summary.files).toBe(1);
  expect(bench.brain.hits(id, 'a')).toEqual(['a.md']);
});

it('names the tasks that changed a file of a feature, newest first', async () => {
  await open();
  const features = ['cart', 'pay'].map(name => ({ name, globs: [`src/${name}/**`] }));
  const { id, rootPath } = await addIndexed('shop', { ...SHOP, 'minion.features.json': JSON.stringify({ features }) });
  const base = await headOf(rootPath);
  const branch = async (name: string, changes: Change) => bench.commit(rootPath, changes, { branch: name, from: base });
  addTask(id, 'in-pay', { headSha: await branch('t1', { 'src/pay/pay.ts': 'export class X {}\n' }) });
  addTask(id, 'in-cart', { headSha: await branch('t2', { 'src/cart/item.ts': 'export class Y {}\n' }) });
  addTask(id, 'gone', { headSha: 'f'.repeat(40) });
  addTask(id, 'not-started', {});
  const merged = await bench.commit(rootPath, { 'src/cart/total.ts': 'export class Z {}\n' });
  await mergeTask(id, 'merged', merged, base);
  await bench.indexed(id, merged);
  const tasksOf = async (name: string) => (await nodeOf(id, (await bench.brain.model(id))!.features.find(feature => feature.name === name)!.id)).taskIds;
  expect(await tasksOf('cart')).toEqual(['merged', 'in-cart']);
  expect(await tasksOf('pay')).toEqual(['in-pay']);
});

it('indexes 3,000 files in small steps and keeps answering', async () => {
  const sizes: number[] = [];
  let count = 0;
  await open({
    store: real => ({
      ...real,
      tx: fn =>
        real.tx(w => {
          count = 0;
          const result = fn({ ...w, saveBrainFiles: (id: Id, change: { changed: readonly BrainFile[]; removed: readonly string[] }) => { count += change.changed.length + change.removed.length; w.saveBrainFiles(id, change); } });
          if (count > 0) sizes.push(count);
          return result;
        }),
    }) as Store,
  });
  const files: Record<string, string> = {};
  for (let i = 0; i < 3000; i++) {
    const others = [1, 2].map(step => `import { load${(i + step) % 3000} } from '../m${(i + step) % 60}/file${(i + step) % 3000}';`).join('\n');
    const body = Array.from({ length: 12 }, (_, k) => `export function step${i}x${k}(value: number): number {\n  return value + ${k};\n}`).join('\n');
    files[`src/m${i % 60}/file${i}.ts`] = `${others}\nexport class Loader${i} { run() {} }\nexport const load${i} = () => new Loader${i}();\n${body}\n`;
  }
  const loop = monitorEventLoopDelay({ resolution: 5 });
  const project = await bench.add('big', files);
  loop.enable();
  await bench.indexed(project.id, await headOf(project.rootPath));
  loop.disable();
  const longest = loop.max / 1e6;
  expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(3000);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(100);

  bench.reads.length = 0;
  loop.reset();
  loop.enable();
  const sha = await bench.commit(project.rootPath, { 'src/m1/file1.ts': 'export class Changed {}\n' });
  reindex(project.id);
  await bench.indexed(project.id, sha);
  loop.disable();
  const longestAgain = loop.max / 1e6;
  expect(bench.reads).toHaveLength(1);

  expect(paths(project.id, 'Loader2500')[0]).toBe('src/m40/file2500.ts');
  await bench.restart();
  expect((await bench.brain.model(project.id))!.summary.files).toBe(3000);
  // Loose, because other suites run at the same time. On a quiet computer it is about 50 ms, most of it one read of the database.
  expect(Math.max(longest, longestAgain)).toBeLessThan(700);
});

// Rows that other services make -------------------------------------------

let created = 0;
const CORE: TaskCore = { state: 'merged' } as TaskCore;
const addTask = (projectId: Id, id: Id, patch: { headSha?: string; mergeSha?: string; mergeBaseSha?: string }) =>
  bench.store.tx(w => {
    if (!w.role(projectId, 'developer')) w.saveRole(projectId, 'developer', { title: 'Developer', access: 'write', instructions: '', bindings: [] });
    w.createTask({ id, projectId, role: 'developer', title: id, brief: 'b', acceptance: 'a', createdAt: bench.now + ++created });
    if (Object.keys(patch).length > 0) w.updateTask(id, patch, bench.now);
  });

const mergeTask = async (projectId: Id, id: Id, mergeSha: string, mergeBaseSha: string) => {
  addTask(projectId, id, { mergeSha, mergeBaseSha });
  bench.store.tx(w => {
    w.applyTransition(id, 'ready', { ...w.task(id)!, ...CORE }, bench.now);
    w.emit({ type: 'task.state', payload: { taskId: id, from: 'ready', to: 'merged', cause: 'merged', task: w.taskView(id)! } as never, projectId, at: bench.now });
  });
};

const startSession = (projectId: Id) =>
  bench.store.tx(w => {
    w.createAccount({ id: 'acc', alias: 'A', provider: 'claude', auth: 'subscription', homeDir: '/x', sandbox: 'not_applicable', createdAt: bench.now });
    w.createSession({ id: 's1', projectId, taskId: null, role: 'lead', accountId: 'acc', title: 't', createdAt: bench.now });
    w.emit({ type: 'session.created', payload: { session: w.sessionView('s1')! }, projectId, sessionId: 's1', at: bench.now });
  });
