import { buildModel, indexFiles } from '@orc/brain';
import { PROJECT_TRAITS, type ProjectScan, type ProjectTrait, type Sha } from '@orc/contracts';
import { clip, oneLine } from '@orc/core';
import type { BlobReader, CommittedFiles } from '@orc/git';
import { looksSecret } from '../brain/secrets.ts';
import { redact } from '../redact.ts';
import { clueOfPackage, cluesOfPath } from './clues.ts';
import { visible } from './text.ts';

const MAX_MANIFESTS = 60;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_FEATURES = 15;
const MAX_FEATURE_NAME = 60;
const MAX_LANGUAGES = 8;
const MAX_INTRO = 400;

const MANIFEST =
  /(?:^|\/)(?:package\.json|composer\.json|pyproject\.toml|requirements[\w.-]*\.txt|pipfile|go\.mod|cargo\.toml|gemfile|pom\.xml|build\.gradle(?:\.kts)?|pubspec\.yaml|[^/]+\.csproj)$/i;
const README = /^readme(?:\.\w+)?$/i;

/** Code that the brain doesn't take apart. Without it, a project of web pages or notebooks would seem to have none. */
const OTHER_CODE = new Map(
  Object.entries({
    html: 'html htm xhtml', templates: 'erb twig hbs handlebars ejs pug haml liquid jinja jinja2 j2 mustache', astro: 'astro', razor: 'cshtml razor vbhtml', jupyter: 'ipynb',
    terraform: 'tf hcl bicep', nix: 'nix', r: 'r rmd', perl: 'pl pm', haskell: 'hs lhs', clojure: 'clj cljs cljc edn', erlang: 'erl hrl', ocaml: 'ml mli', fsharp: 'fsx fsi', nim: 'nim',
    crystal: 'cr', groovy: 'groovy', solidity: 'sol', 'visual basic': 'vb bas', pascal: 'pas dpr', fortran: 'f f90 f95 for', cobol: 'cob cbl', ada: 'adb ads', lisp: 'lisp lsp el scm rkt',
    assembly: 'asm s', verilog: 'v sv vhd vhdl', coffeescript: 'coffee', elm: 'elm', purescript: 'purs', matlab: 'mlx', apex: 'cls trigger', abap: 'abap', tcl: 'tcl', batch: 'bat cmd', fish: 'fish',
    awk: 'awk', graphql: 'graphql gql', protobuf: 'proto', prisma: 'prisma', xaml: 'xaml axaml', qml: 'qml', sass: 'sass styl', haxe: 'hx', d: 'd', gleam: 'gleam', actionscript: 'as', autohotkey: 'ahk',
  }).flatMap(([language, extensions]) => extensions.split(' ').map(extension => [extension, language] as const)),
);
export const codeLanguage = (path: string, language: string | null): string | null =>
  language === 'markdown' ? null : (language ?? OTHER_CODE.get(/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '') ?? null);

const SMALL = 100;
const MEDIUM = 800;
const sizeOf = (codeFiles: number): ProjectScan['size'] =>
  codeFiles === 0 ? 'empty' : codeFiles <= SMALL ? 'small' : codeFiles <= MEDIUM ? 'medium' : 'large';

const depth = (path: string): number => path.split('/').length;

/** What a manifest names. Of package.json only the dependencies; the others are taken apart into words. */
const packagesIn = (path: string, text: string): string[] => {
  if (!/\.json$/i.test(path)) return text.match(/[@A-Za-z0-9][@\w./-]*/g) ?? [];
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return ['dependencies', 'devDependencies', 'peerDependencies', 'require', 'require-dev'].flatMap(key => Object.keys(manifest[key] ?? {}));
  } catch {
    return [];
  }
};

/**
 * What a project is, from its committed files. Reads only its manifests and the README at the top,
 * and nothing that looks like a secret; everything else counts by its path. Ignored and uncommitted
 * files can't get in.
 */
export const scanProject = async (committed: CommittedFiles, { root, sha, name, signal }: { root: string; sha: Sha; name: string; signal: AbortSignal }): Promise<ProjectScan> => {
  const files = await committed.list(root, sha);
  signal.throwIfAborted();
  const blobs = new Map(files.map(({ path, blob }) => [path, blob]));
  const manifests = files
    .map(({ path }) => path)
    .filter(path => MANIFEST.test(path) && !looksSecret(path) && !/(?:^|\/)(?:node_modules|vendor)\//.test(path))
    .sort((a, b) => depth(a) - depth(b))
    .slice(0, MAX_MANIFESTS);
  const readable = new Set([...manifests, ...files.map(({ path }) => path).filter(path => README.test(path))]);

  const texts = new Map<string, string>();
  let reader: Promise<BlobReader> | null = null;
  try {
    const { entries } = await indexFiles({
      files: files.map(({ path, blob, size }) => ({ path, hash: blob, size })),
      read: async (path, maxBytes) => {
        if (!readable.has(path)) return null;
        return (await (reader ??= committed.open(root))).read(blobs.get(path)!, maxBytes);
      },
      signal,
    });
    for (const path of manifests) {
      const bytes = await (await (reader ??= committed.open(root))).read(blobs.get(path)!, MAX_MANIFEST_BYTES);
      signal.throwIfAborted();
      if (bytes) texts.set(path, new TextDecoder().decode(bytes));
    }

    const { features } = await buildModel({ projectName: name, entries });
    const own = entries.filter(entry => entry.skipped !== 'generated');
    const code = own.flatMap(({ path, language }) => codeLanguage(path, language) ?? []);
    const languages = new Map<string, number>();
    for (const language of code) languages.set(language, (languages.get(language) ?? 0) + 1);
    const intro = entries.find(entry => README.test(entry.path) && entry.intro)?.intro;
    const clues = [
      ...own.flatMap(({ path }) => cluesOfPath(path)),
      ...[...texts].flatMap(([path, text]) => packagesIn(path, text).flatMap(found => clueOfPackage(found, /package\.json$/i.test(path)) ?? [])),
    ];
    const traits = new Set<ProjectTrait>(clues.flatMap(clue => clue.traits ?? []));
    const bySize = features.filter(feature => feature.root !== '').sort((a, b) => b.files.length - a.files.length);

    return {
      size: sizeOf(code.length),
      files: files.length,
      codeFiles: code.length,
      languages: [...languages].map(([language, count]) => ({ language, files: count })).sort((a, b) => b.files - a.files).slice(0, MAX_LANGUAGES),
      frameworks: [...new Set(clues.flatMap(clue => clue.name ?? []))].sort(),
      traits: PROJECT_TRAITS.filter(trait => traits.has(trait)),
      features: bySize.slice(0, MAX_FEATURES).map(feature => clip(oneLine(redact(visible(feature.name))), MAX_FEATURE_NAME)),
      featureCount: bySize.length,
      intro: intro ? clip(oneLine(redact(visible(intro))), MAX_INTRO) || null : null,
    };
  } finally {
    // Still opening when it failed: then there is nothing to close.
    await (reader as Promise<BlobReader> | null)?.then(open => open.close(), () => {});
  }
};
