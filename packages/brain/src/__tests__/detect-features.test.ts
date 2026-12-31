import { describe, expect, it, vi } from 'vitest';
import type { ProjectModel } from '../types.ts';
import { modelOf, type Repo } from './helpers.ts';

// Every index run starts a worker and compiles grammars, which takes seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

const filesOf = ({ features }: ProjectModel): Record<string, string[]> => Object.fromEntries(features.map(({ name, files }) => [name, files]));
const linksOf = ({ features, links }: ProjectModel): string[] => {
  const names = new Map(features.map(({ id, name }) => [id, name]));
  return links.map(({ from, to }) => `${names.get(from)} -> ${names.get(to)}`);
};
const many = (folder: string, count: number, text = ''): Repo => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${folder}/f${i}.ts`, text]));

describe('detectFeatures', () => {
  // The server is large enough to be split. All that its leftovers import is the contracts.
  const monorepo: Repo = {
    'package.json': '{"name":"all"}',
    'packages/contracts/package.json': '{"name":"@x/contracts","main":"src/index.ts"}',
    'packages/contracts/src/index.ts': 'export const a = 1',
    'packages/config/package.json': '{"name":"@x/config"}',
    'packages/config/base.json': '{}',
    'apps/server/package.json': '{"name":"server","description":"Answers the web app"}',
    'apps/server/src/app.ts': "import '@x/contracts'; import './chat/f0'",
    'apps/server/src/config.ts': "import '@x/contracts'",
    'apps/server/src/config.test.ts': "import '@x/contracts'",
    'apps/server/src/clock/now.ts': "import '../chat/f1'",
    'apps/server/src/testing/client.ts': "import '../chat/f1'",
    'apps/server/src/testing/server.ts': "import '../chat/f1'",
    'apps/server/src/testing/wait.ts': "import '../chat/f1'",
    ...many('apps/server/src/chat', 50, "import '@x/contracts'"),
    ...many('apps/server/src/board', 50, "import '../chat/f1'"),
  };

  it('keeps every file with the package or folder it lies in, whatever it imports', async () => {
    const model = await modelOf(monorepo);
    const files = filesOf(model);
    expect(Object.keys(files)).toEqual(['Server', 'Board', 'Chat', 'Config', 'Contracts']);
    expect(files['Contracts']).toEqual(['packages/contracts/package.json', 'packages/contracts/src/index.ts']);
    expect(files['Server']).toEqual([
      'apps/server/package.json', 'apps/server/src/app.ts', 'apps/server/src/clock/now.ts', 'apps/server/src/config.test.ts', 'apps/server/src/config.ts',
      'apps/server/src/testing/client.ts', 'apps/server/src/testing/server.ts', 'apps/server/src/testing/wait.ts',
    ]);
    expect(model.features[0]).toMatchObject({ root: 'apps/server', description: 'Answers the web app' });
  });

  it('points links from the importing feature to the imported one', async () => {
    expect(linksOf(await modelOf(monorepo)).sort()).toEqual(['Board -> Chat', 'Chat -> Contracts', 'Server -> Chat', 'Server -> Contracts']);
  });

  it('groups an app with src/features by feature, with its tests', async () => {
    const model = await modelOf({
      'package.json': '{"name":"shop"}', 'vite.config.ts': '', 'eslint.config.js': '', 'vitest.config.ts': '',
      'src/main.tsx': "import './features/cart/Cart'",
      ...many('src/components', 3),
      'src/features/cart/Cart.tsx': "import '../../components/f0'", 'src/features/cart/api.ts': "import '../payment/pay'", 'src/features/cart/__tests__/Cart.test.tsx': "import '../../payment/pay'",
      'src/features/payment/pay.ts': '', 'src/features/payment/card.ts': '', 'src/features/payment/sum.ts': '',
    });
    expect(filesOf(model)).toEqual({
      Components: ['src/components/f0.ts', 'src/components/f1.ts', 'src/components/f2.ts'],
      Cart: ['src/features/cart/Cart.tsx', 'src/features/cart/__tests__/Cart.test.tsx', 'src/features/cart/api.ts'],
      Payment: ['src/features/payment/card.ts', 'src/features/payment/pay.ts', 'src/features/payment/sum.ts'],
    });
    expect(linksOf(model).sort()).toEqual(['Cart -> Components', 'Cart -> Payment']);
  });

  it('gives the files at the top of a small app a feature of their own', async () => {
    const model = await modelOf({
      'README.md': '# App', 'app.py': 'import store.rows', 'cli.py': '', 'src/extra.py': '',
      'store/rows.py': '', 'store/files.py': '', 'store/cache.py': '',
      'tests/a_test.py': 'import app', 'tests/b_test.py': '', 'tests/helpers/c.py': '',
    });
    expect(filesOf(model)).toEqual({
      'Top level': ['README.md', 'app.py', 'cli.py', 'src/extra.py'],
      Store: ['store/cache.py', 'store/files.py', 'store/rows.py'],
      Tests: ['tests/a_test.py', 'tests/b_test.py', 'tests/helpers/c.py'],
    });
  });

  it('counts the smallest folders to the ones above when there are too many', async () => {
    const repo: Repo = { ...many('app/big', 90) };
    for (let i = 0; i < 205; i++) Object.assign(repo, many(`app/big/part${i}`, 3));
    const { features, unassigned } = await modelOf(repo);
    expect(features).toHaveLength(200);
    expect(features[0]).toMatchObject({ name: 'Big', root: 'app/big' });
    expect(features[0]!.files).toHaveLength(90 + 6 * 3);
    expect(unassigned).toBe(0);
  });

  it('keeps a package inside another folder apart, but not one that only tests something', async () => {
    const model = await modelOf({
      ...many('desktop/ui', 3), 'desktop/shell/Cargo.toml': '[package]\nname = "shell"\n', 'desktop/shell/src/main.rs': '',
      'desktop/tests/sample/package.json': '{"name":"sample"}', 'desktop/tests/sample/a.ts': '',
    });
    expect(filesOf(model)).toEqual({
      Desktop: ['desktop/tests/sample/a.ts', 'desktop/tests/sample/package.json', 'desktop/ui/f0.ts', 'desktop/ui/f1.ts', 'desktop/ui/f2.ts'],
      Shell: ['desktop/shell/Cargo.toml', 'desktop/shell/src/main.rs'],
    });
  });
});
