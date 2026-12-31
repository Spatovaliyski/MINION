import { expect, it } from 'vitest';
import type { CommittedFiles } from '@orc/git';
import { scanProject } from './scan.ts';

const project = (files: Record<string, string>) => {
  const read: string[] = [];
  let closed = 0;
  const committed: CommittedFiles = {
    list: async () => Object.entries(files).map(([path, text]) => ({ path, blob: `blob of ${path}`, size: text.length })),
    open: async () => ({
      read: async blob => {
        const path = blob.replace('blob of ', '');
        read.push(path);
        return new TextEncoder().encode(files[path]!);
      },
      close: async () => void closed++,
    }),
    changed: async () => null,
  };
  const scan = (signal = new AbortController().signal) => scanProject(committed, { root: '/shop', sha: 'a'.repeat(40), name: 'shop', signal });
  return { scan, read, closed: () => closed };
};

const many = (folder: string, count: number, extension = 'ts') => Object.fromEntries(Array.from({ length: count }, (_, n) => [`${folder}/file${n}.${extension}`, '']));

it('tells languages, frameworks and what a product has from paths and manifests', async () => {
  const { scan, read, closed } = project({
    'README.md': '# Shop\n\nSells tea and cups to people in a hurry.\n',
    'package.json': JSON.stringify({ description: 'django', dependencies: { react: '1', fastify: '1', stripe: '1' }, devDependencies: { vitest: '1' } }),
    'worker/pyproject.toml': 'dependencies = ["torch>=2", "next"]',
    'Dockerfile': 'FROM node',
    '.github/workflows/check.yml': 'on: push',
    'db/migrations/1.sql': '',
    'src/checkout/pay.test.ts': '',
    ...many('src/catalogue', 5, 'tsx'),
    ...many('node_modules/vue', 50, 'js'),
  });
  expect(await scan()).toMatchObject({
    size: 'small',
    languages: [{ language: 'typescript', files: 6 }, { language: 'sql', files: 1 }],
    frameworks: ['Docker', 'Fastify', 'Machine learning', 'React', 'Stripe'],
    traits: ['ui', 'api', 'database', 'payments', 'tests', 'ci', 'infrastructure', 'ai', 'data'],
    intro: 'Sells tea and cups to people in a hurry.',
  });
  // Nothing of the code itself.
  expect(new Set(read)).toEqual(new Set(['README.md', 'package.json', 'worker/pyproject.toml']));
  expect(closed()).toBe(1);
});

it.each([
  [0, 'empty'],
  [100, 'small'],
  [101, 'medium'],
  [801, 'large'],
])('with %i files of code is %s', async (count, size) => {
  expect((await project({ 'README.md': 'Hi', ...many('src/a', count) }).scan()).size).toBe(size);
});

it.each(['index.html', 'analysis.ipynb', 'main.tf', 'pages/index.astro', 'Main.hs', 'Views/Home.cshtml', 'model.R'])('knows that %s is code', async path => {
  expect(await project({ 'README.md': 'Hi', [path]: '' }).scan()).toMatchObject({ size: 'small', codeFiles: 1 });
});

it('is empty with nothing but documents and settings', async () => {
  expect(await project({ 'README.md': 'Hi', 'docs/plan.md': '', LICENSE: '', '.gitignore': '', 'settings.json': '{}', 'compose.yml': '', 'logo.png': '' }).scan()).toMatchObject({ size: 'empty', codeFiles: 0, languages: [] });
});

it('takes known secrets out of the introduction, and takes it only from the README', async () => {
  const secret = 'sk_live_abcdefghijklmnop1234';
  expect((await project({ 'README.md': `# Shop\n\nCall the shop with the key ${secret} to buy tea.\n` }).scan()).intro).toBe('Call the shop with the key [redacted] to buy tea.');
  expect((await project({ 'package.json': '{"description":"A description from somewhere else"}' }).scan()).intro).toBeNull();
});

it('never opens what looks like a secret, and tells nothing about it', async () => {
  const { scan, read } = project({ '.env': 'KEY=1', 'secrets/credentials.json': '{}', '.aws/package.json': '{"dependencies":{"react":"1"}}', 'src/a.ts': '' });
  const found = await scan();
  expect(read).toEqual([]);
  expect(JSON.stringify(found)).not.toMatch(/env|credentials|aws|React/i);
});

it('copes with broken manifests', async () => {
  expect(await project({ 'package.json': '{ oops', 'a/package.json': '[]', 'b/package.json': 'null', 'c/package.json': '{"dependencies":"react"}' }).scan()).toMatchObject({ frameworks: [], size: 'empty' });
});

it('ends when it is stopped', async () => {
  await expect(project(many('src', 3)).scan(AbortSignal.abort())).rejects.toThrow();
});
