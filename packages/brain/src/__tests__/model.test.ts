import { describe, expect, it, vi } from 'vitest';
import { FEATURES_FILE, parseFeaturesFile } from '../features-file.ts';
import { buildGraph } from '../graph.ts';
import { ImportResolver } from '../resolver.ts';
import { indexRepo, modelOf, type Repo } from './helpers.ts';

// Every index run starts a worker and compiles grammars, which takes seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

const resolveAll = async (repo: Repo, path: string): Promise<Record<string, string[]>> => {
  const { entries } = await indexRepo(repo);
  const resolver = ImportResolver.from(entries);
  const entry = entries.find(item => item.path === path)!;
  return Object.fromEntries(entry.imports.map(source => [source, resolver.resolve(entry, source)]));
};

describe('imports', () => {
  it('finds TypeScript files, workspace packages and aliases', async () => {
    const repo: Repo = {
      'packages/core/package.json': '{"name":"@x/core","exports":{".":"./src/index.ts"}}',
      'packages/core/src/index.ts': '',
      'packages/core/src/deep.ts': '',
      'packages/dist-only/package.json': '{"name":"built","main":"dist/index.js"}',
      'packages/dist-only/src/index.tsx': '',
      'apps/web/tsconfig.json': '{ // comment\n "compilerOptions": { "paths": { "@/*": ["./src/*"], "*": ["./src/*"], }, } }',
      'apps/web/src/utils/index.ts': '',
      'apps/web/src/Card.tsx': '',
      'apps/web/src/Card.scss': '',
      'apps/web/src/a/page.ts': `import '../Card.js'; import '@/Card'; import 'utils'; import '@x/core'; import '@x/core/deep'; import 'built';
        import 'react'; import '../../../../../etc/passwd'; import '../Card.scss?inline'; import './missing'; import '/abs'; import 'constructor';`,
    };
    expect(await resolveAll(repo, 'apps/web/src/a/page.ts')).toEqual({
      '../Card.js': ['apps/web/src/Card.tsx'],
      '@/Card': ['apps/web/src/Card.tsx'],
      utils: ['apps/web/src/utils/index.ts'],
      '@x/core': ['packages/core/src/index.ts'],
      '@x/core/deep': ['packages/core/src/deep.ts'],
      built: ['packages/dist-only/src/index.tsx'],
      react: [],
      '../../../../../etc/passwd': [],
      '../Card.scss?inline': ['apps/web/src/Card.scss'],
      './missing': [],
      '/abs': [],
      constructor: [],
    });
  });

  it('finds Python modules', async () => {
    const repo: Repo = {
      'app/__init__.py': '', 'app/db/__init__.py': '', 'app/db/rows.py': '', 'src/tool/cli.py': '',
      'app/web/view.py': 'from ..db.rows import Row\nfrom . import nothing\nimport app.db\nimport tool.cli\nimport os\nfrom ..db import rows',
    };
    expect(await resolveAll(repo, 'app/web/view.py')).toEqual({
      '..db.rows.Row': ['app/db/rows.py'], '.nothing': [], 'app.db': ['app/db/__init__.py'], 'tool.cli': ['src/tool/cli.py'], os: [], '..db.rows': ['app/db/rows.py'],
    });
  });

  it('finds Go, Rust, Java, C# and C++ files', async () => {
    const repo: Repo = {
      'go.mod': 'module example.com/app\n', 'store/row_test.go': 'package store', 'store/row.go': 'package store', 'main.go': 'package main\nimport ("fmt"; "example.com/app/store")',
      'crate/Cargo.toml': '[package]\nname = "my-crate"\n', 'crate/src/lib.rs': 'mod a; use crate::a::b::Thing; use std::io; use self::a::X;',
      'crate/src/a.rs': 'use super::Y; mod b;', 'crate/src/a/b.rs': '', 'bin/src/main.rs': 'use my_crate::a::Q;',
      'j/com/x/A.java': 'import com.x.db.Row; import java.util.List;', 'j/com/x/db/Row.java': '',
      'cs/A.cs': 'using Game.Combat; using System;', 'cs/combat/Hit.cs': 'namespace Game.Combat { class Hit {} }', 'cs/combat/Miss.cs': 'namespace Game.Combat { class Miss {} }',
      'c/a.cpp': '#include "a.h"\n#include "core/b.h"\n#include <vector>', 'c/a.h': '', 'c/include/core/b.h': '',
    };
    expect(await resolveAll(repo, 'main.go')).toEqual({ fmt: [], 'example.com/app/store': ['store/row.go'] });
    expect(await resolveAll(repo, 'crate/src/lib.rs')).toEqual({
      'mod a': ['crate/src/a.rs'], 'crate::a::b::Thing': ['crate/src/a/b.rs'], 'std::io': [], 'self::a::X': ['crate/src/a.rs'],
    });
    expect(await resolveAll(repo, 'crate/src/a.rs')).toEqual({ 'super::Y': ['crate/src/lib.rs'], 'mod b': ['crate/src/a/b.rs'] });
    expect(await resolveAll(repo, 'bin/src/main.rs')).toEqual({ 'my_crate::a::Q': ['crate/src/a.rs'] });
    expect(await resolveAll(repo, 'j/com/x/A.java')).toEqual({ 'com.x.db.Row': ['j/com/x/db/Row.java'], 'java.util.List': [] });
    expect(await resolveAll(repo, 'cs/A.cs')).toEqual({ 'Game.Combat': ['cs/combat/Hit.cs'], System: [] });
    expect(await resolveAll(repo, 'c/a.cpp')).toEqual({ 'a.h': ['c/a.h'], 'core/b.h': ['c/include/core/b.h'], vector: [] });
  });

  it('finds SCSS partials and Godot resources', async () => {
    const repo: Repo = {
      's/a.scss': "@use 'vars';\n@use './mixins';", 's/_vars.scss': '', 's/mixins.scss': '',
      'game/project.godot': '', 'game/ui/hud.gd': '', 'game/player.gd': 'const Hud = preload("res://ui/hud.gd")',
    };
    expect(await resolveAll(repo, 's/a.scss')).toEqual({ vars: ['s/_vars.scss'], './mixins': ['s/mixins.scss'] });
    expect(await resolveAll(repo, 'game/player.gd')).toEqual({ 'res://ui/hud.gd': ['game/ui/hud.gd'] });
  });
});

const shop: Repo = {
  'README.md': '# Shop\n\nA small shop for painted icons, made as an example.',
  'package.json': '{"name":"shop"}',
  'src/checkout/cart.ts': "import { sum } from '../payment/sum'; export class Cart {}",
  'src/checkout/page.ts': "import '../payment/pay'; import './cart'",
  'src/checkout/steps.ts': '',
  'src/checkout/style.css': '.cart {}',
  'src/payment/sum.ts': 'export const sum = 1',
  'src/payment/pay.ts': '',
  'src/payment/card.ts': '',
  'src/tiny/one.ts': "import '../payment/card'",
  'tests/cart.test.ts': "import { Cart } from '../src/checkout/cart'",
  'tests/unlinked.test.ts': '',
  '.github/x.ts': '',
  'skills/icons/SKILL.md': '---\nname: painted-icons\ndescription: How we paint icons\n---\nLook at `src/checkout/style.css` or src/checkout/. All code is in src/.',
  'skills/icons/templates/a.ts': '', 'skills/icons/templates/b.ts': '', 'skills/icons/templates/c.ts': '',
  'skills/pay/SKILL.md': '---\nname: pay\ndescription: Payments\nglobs: src/pay*/**, src/none/**\n---\nsrc/checkout/cart.ts',
  'skills/plain/SKILL.md': 'No front matter',
};

describe('features', () => {
  it('follows folders, and keeps together what is too small to be one', async () => {
    const { features, links, unassigned } = await modelOf(shop);
    expect(features.map(({ name, root, files }) => [name, root, files])).toEqual([
      ['Top level', '', ['README.md', 'package.json', 'src/tiny/one.ts', 'tests/cart.test.ts', 'tests/unlinked.test.ts']],
      ['Checkout', 'src/checkout', ['src/checkout/cart.ts', 'src/checkout/page.ts', 'src/checkout/steps.ts', 'src/checkout/style.css']],
      ['Payment', 'src/payment', ['src/payment/card.ts', 'src/payment/pay.ts', 'src/payment/sum.ts']],
    ]);
    const [top, checkout, payment] = features.map(({ id }) => id);
    expect(links.map(({ from, to, files }) => [from, to, files])).toEqual([[checkout, payment, 2], [top, checkout, 1], [top, payment, 1]]);
    expect(unassigned).toBe(Object.keys(shop).length - 12);
  });

  it('keeps ids when files are added elsewhere, in any order of the input', async () => {
    const before = await modelOf(shop);
    const after = await modelOf({ 'src/admin/a.ts': '', 'src/admin/b.ts': '', 'src/admin/c.ts': '', ...shop, 'src/checkout/new.ts': '' });
    const ids = (model: typeof before) => Object.fromEntries(model.features.map(({ name, id }) => [name, id]));
    expect(ids(after)).toMatchObject(ids(before));
    expect(after.features).toHaveLength(4);
    for (const { id } of after.features) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('makes every package a feature and tells equal names apart', async () => {
    const { features } = await modelOf({
      'packages/git/package.json': '{"name":"g","description":"Worktrees"}', 'packages/git/src/index.ts': '',
      'apps/web/package.json': '{}', 'apps/web/src/hooks/a.ts': '', 'apps/admin/package.json': '{}', 'apps/admin/src/a.ts': '',
      'games/web/a.ts': '', 'games/web/b.ts': '', 'games/web/c.ts': '', 'games/d.ts': '',
    });
    expect(features.map(({ name, description }) => [name, description])).toEqual([['Admin', null], ['Web', null], ['Games', null], ['Git', 'Worktrees']]);
  });

  it('splits a folder that is too large', async () => {
    const repo: Repo = { 'package.json': '{}', 'app/package.json': '{}', 'app/src/root.ts': '' };
    for (const part of ['chat', 'board']) for (let i = 0; i < 50; i++) repo[`app/src/${part}/f${i}.ts`] = "import '../root'";
    expect((await modelOf(repo)).features.map(({ name, files }) => [name, files.length])).toEqual([['App', 2], ['Board', 50], ['Chat', 50]]);
    repo['app/src/services/a.ts'] = repo['app/src/services/b.ts'] = repo['app/src/services/c.ts'] = '';
    expect((await modelOf(repo)).features.map(({ name }) => name)).toEqual(['App', 'Board', 'Chat', 'Services']);
  });

  it('uses the whole project when it has no folders', async () => {
    const { features } = await modelOf({ 'a.py': '', 'b.py': '' });
    expect(features).toMatchObject([{ name: 'Demo', root: '', files: ['a.py', 'b.py'] }]);
    expect((await modelOf({ 'notes.txt': '' })).features).toEqual([]);
  });

  it('prefers the features file', async () => {
    const file = JSON.stringify({
      features: [
        { id: 'pay', name: 'Money', globs: ['src/payment/**', 'src/checkout/cart.ts'], description: 'All\nabout money' },
        { name: 'Cart', globs: ['src/checkout'] },
        { name: 'Empty', globs: ['nothing/**'] },
      ],
    });
    const model = await modelOf(shop, file);
    expect(model.features.map(({ name, description, files, source }) => [name, description, files.length, source])).toEqual([
      ['Cart', null, 4, 'declared'], ['Empty', null, 0, 'declared'], ['Money', 'All about money', 4, 'declared'],
    ]);
    expect(model.problems).toContain('No file belongs to the feature "Empty"');
    // cart.ts is in both, so only page.ts makes Cart depend on Money.
    expect(model.links.map(({ files }) => files)).toEqual([1]);
    const renamed = parseFeaturesFile(file.replace('Money', 'Cash')).features!;
    expect(renamed.map(({ id }) => id)).toContain(model.features[2]!.id);
  });

  it('reports mistakes in the features file and detects features instead', async () => {
    const model = await modelOf(shop, '{ features: }');
    expect(model.features).toHaveLength(3);
    expect(model.problems[0]).toBe(`${FEATURES_FILE}: not valid JSON`);
    const { features, problems } = parseFeaturesFile(JSON.stringify({ features: [1, { globs: ['a'] }, { name: 'A', globs: ['../x', 'a'] }, { name: 'a', globs: ['b'] }, { name: 'B' }] }));
    expect(features!.map(({ name, globs }) => [name, globs])).toEqual([['A', ['a']]]);
    expect(problems).toHaveLength(5);
  });
});

describe('skills', () => {
  it('links by declared globs, otherwise by the paths in the text', async () => {
    const { skills, features, problems } = await modelOf(shop);
    const [, checkout, payment] = features.map(({ id }) => id);
    expect(skills.map(({ name, description, featureIds, linkedBy }) => [name, description, featureIds, linkedBy])).toEqual([
      ['painted-icons', 'How we paint icons', [checkout], 'mentions'],
      ['pay', 'Payments', [payment], 'declared'],
      ['plain', '', [], 'none'],
    ]);
    expect(problems).toEqual(['skills/pay/SKILL.md: "src/none/**" matches no file of a feature', 'skills/plain/SKILL.md: No front matter']);
  });

  it('reads the rules of the repository too, but no other text beside them', async () => {
    const rule = '---\ndescription: How we charge\npaths:\n  - src/payment/**\n---\n';
    const { skills, features } = await modelOf({ ...shop, '.ai/rules/money.md': rule, '.ai/style-profile.md': rule, 'docs/.ai/rules/x.md': rule });
    expect(skills.filter(({ path }) => path.includes('.ai/'))).toMatchObject([{ name: 'money', path: '.ai/rules/money.md', featureIds: [features[2]!.id], linkedBy: 'declared' }]);
  });

  it('links by feature name and reports unknown ones', async () => {
    const { skills, features, problems } = await modelOf({ ...shop, 'skills/pay/SKILL.md': '---\nname: pay\ndescription: x\nfeatures: [checkout, Nope]\n---\n' });
    expect(skills[1]).toMatchObject({ featureIds: [features[1]!.id], linkedBy: 'declared' });
    expect(problems).toContain('skills/pay/SKILL.md: there is no feature "Nope"');
  });
});

describe('graph', () => {
  it('has a node for everything and only edges between known nodes', async () => {
    const graph = buildGraph(await modelOf(shop));
    const ids = new Set(graph.nodes.map(({ id }) => id));
    expect(graph.nodes[0]).toMatchObject({ id: 'root', kind: 'root', label: 'Demo', description: 'A small shop for painted icons, made as an example.' });
    expect(graph.edges.every(({ source, target }) => ids.has(source) && ids.has(target))).toBe(true);
    expect(new Set(graph.edges.map(({ id }) => id)).size).toBe(graph.edges.length);
    expect(graph.counts).toEqual({ features: 3, skills: 3, links: 5, files: Object.keys(shop).length, symbols: 3 });
  });

  it('is the same however the files were listed', async () => {
    const reversed = Object.fromEntries(Object.entries(shop).reverse());
    expect(JSON.stringify(buildGraph(await modelOf(reversed)))).toBe(JSON.stringify(buildGraph(await modelOf(shop))));
  });
});
