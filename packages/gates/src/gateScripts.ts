/**
 * Which changed files can decide whether a gate passes. An unneeded flag costs the owner one click,
 * a missing one lets an agent approve its own work, so doubt means flag.
 */
import type { DiffFile } from '@orc/contracts';
import { isCalled, type Called } from './called.ts';
import type { FileChanges } from './patch.ts';

/** Matched against the lower-cased file name, in any folder. */
const FILES = [
  // JavaScript and TypeScript
  /^(vite|vitest|jest|playwright|cypress|karma|ava|babel|webpack|rollup|rspack|rsbuild|esbuild|tsup|eslint|prettier|stylelint|svelte|next|nuxt|astro|wdio|web-test-runner|stryker)([.-][\w.-]+)?\.(config|conf|workspace|setup)(\.[\w-]+)?\.([cm]?[jt]s|json|ya?ml)$/,
  /^(vitest|jest)\.(workspace|setup|preset|environment)\./,
  /^(vitest|jest|playwright|cypress|mocha|ava|karma|wdio)[\w.-]*\.(json|ya?ml|toml)$/,
  /^setuptests\.[cm]?[jt]sx?$/,
  /^\.(babelrc|mocharc|nycrc|c8rc|swcrc|eslintrc|prettierrc|stylelintrc|oxlintrc|taprc)(\..+)?$/,
  /^\.(eslint|prettier|stylelint)ignore$/,
  /^(tsconfig|jsconfig)[\w.-]*\.json$/,
  /^(turbo|nx|project|angular|deno|biome)\.jsonc?$/,
  /^(\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.[cm]?js|pnpm-workspace\.yaml|bunfig\.toml|\.node-version|\.nvmrc|\.tool-versions|\.?mise\.toml)$/,
  // The setup of a check worktree installs from these, so one line can swap the test runner.
  /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|go\.(work\.)?sum|packages\.lock\.json|package\.resolved|gradle\.lockfile)$/,
  /^(yarn|cargo|poetry|uv|pdm|pylock|pixi|pipfile|gemfile|composer|mix|pubspec|podfile|flake|conan|vcpkg|paket)\.lock$/,
  /^(requirements|constraints)[\w.-]*\.txt$|^(pylock[\w.-]*|libs\.versions)\.toml$|^(gemfile|pipfile|composer\.json)$/,
  // Decide which files a commit takes along and what a checkout makes of them.
  /^\.git(attributes|ignore)$/,
  // Applied to installed packages, such as the test runner.
  /\.patch$/,
  // Python
  /^(\.?pytest\.(ini|toml)|\.flake8|\.?pylintrc|pyrightconfig\.json|tox\.ini|setup\.cfg|setup\.py|pyproject\.toml|conftest\.py|noxfile\.py|\.coveragerc|mypy\.ini|\.?ruff\.toml|(site|user)customize\.py)$/,
  // .NET
  /\.(csproj|fsproj|vbproj|sln|slnx|runsettings|props|targets|rsp)$/,
  /^(global\.json|nuget\.config|\.editorconfig|xunit\.runner\.json)$/,
  // Rust
  /^(build\.rs|rust-toolchain(\.toml)?|nextest\.toml|clippy\.toml)$/,
  // Godot
  /^(project\.godot|\.gutconfig\.json|gdunit4?\.cfg|export_presets\.cfg|override\.cfg)$/,
  // General build tools
  /^(makefile|gnumakefile|justfile|taskfile\.ya?ml|rakefile|cmakelists\.txt|.+\.mk|pom\.xml|mvnw|gradlew|.+\.gradle(\.kts)?|gradle\.properties|.+\.cmake)$/,
  // cmd.exe looks in the current folder before PATH, so vitest.cmd next to package.json runs instead of the real one.
  /\.(cmd|bat|com|exe)$/,
  // The same with other endings that Windows starts, and for Python, which imports from the current folder first.
  /^(node|npm|npx|pnpm|yarn|bun|deno|tsc|tsx|vite|vitest|jest|mocha|ava|eslint|biome|prettier|playwright|cypress|pytest|unittest|tox|nox|python|cargo|go|dotnet)\.(js|jse|vbs|vbe|wsf|wsh|msc|py)$/,
];

const PATHS = [
  /(^|\/)\.cargo\/config(\.toml)?$/,
  // Without the slash at the end too: a link or submodule can take the place of the folder.
  /(^|\/)addons\/(gut|gdunit4)(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)\.yarn\/(releases|plugins|patches|sdks)\//,
  /(^|\/)(\.mvn|gradle\/wrapper|buildsrc)\//,
  /(^|\/)(pytest|_pytest|unittest|pluggy)\/__(init|main)__\.py$/,
  // Runs before the tests and could change what they call.
  /(^|\/)(__tests__|tests?|specs?|e2e)\/(.*\/)?((global|test|vitest|jest)-?)?(setup|teardown)(-?(tests?|files?|env))?\.[cm]?[jt]sx?$/,
];

/** A release number, never something a shell could run successfully. */
const RELEASE = String.raw`\d+(?:\.(?:\d+|x|\*)){0,2}(?:[-+][\w.+-]+)?`;
const BOUND = String.raw`(?:[\^~]|[<>]=?|=)?${RELEASE}`;
/** No < or > at the start or after ||, where a shell reads them as a redirection that succeeds. */
const RANGE = new RegExp(
  String.raw`^(?:workspace:(?:[\^~*]|[\^~]?${RELEASE})|catalog:[\w-]*|[\^~]?${RELEASE}(?:\s*\|\|\s*[\^~]?${RELEASE}|\s+(?:-\s+)?${BOUND})*)$`,
);

const JSON_PAIR = /^\s*"(@?[\w.~-]+(?:\/[\w.~-]+)?)"\s*:\s*"([^"\\]{0,100})"\s*,?\s*$/;
const USUAL_SCRIPTS = new Set(
  ['test', 'tests', 'lint', 'build', 'check', 'typecheck', 'types', 'unit', 'e2e', 'verify', 'ci', 'prepare', 'install'].flatMap(name => [name, `pre${name}`, `post${name}`]),
);

/**
 * Only dependency versions and the description may change unflagged. A brace or section header may
 * not: it can move the lines after it out of "scripts", and `pnpm -r test` silently skips a package
 * without that script. Neither may the name, because a --filter that finds no package succeeds.
 */
const harmlessPackageLine = (line: string, scripts: Set<string>) => {
  if (line.trim() === '') return true;
  const [, key, value] = JSON_PAIR.exec(line) ?? [];
  if (key === undefined) return false;
  if (key === 'description') return true;
  // A second "test" entry further down would win over the real one, however it looks.
  return !scripts.has(key.toLowerCase()) && !USUAL_SCRIPTS.has(key.toLowerCase()) && RANGE.test(value!);
};

const TOML_VERSION = String.raw`"[\^~=<>]*\s*\d[\w.*+, <>=^~-]*"`;
const TOML_FIELD = String.raw`(?:version\s*=\s*${TOML_VERSION}|features\s*=\s*\[[^\]]*\]|(?:default-features|optional)\s*=\s*(?:true|false))`;
/** With a comma required between fields. An optional one gives each space two readings, and the time doubles with every field. */
const TOML_DEPENDENCY = new RegExp(String.raw`^\s*[\w-]+\s*=\s*(?:${TOML_VERSION}|\{\s*${TOML_FIELD}(?:\s*,\s*${TOML_FIELD})*\s*,?\s*\})\s*$`);
const harmlessCargoLine = (line: string) => /^\s*(#.*|\[(dev-|build-)?dependencies\])?\s*$/.test(line) || TOML_DEPENDENCY.test(line);

export const isGateScript = (
  name: string,
  { file, change, unseen, called }: { file: DiffFile; change: FileChanges | undefined; unseen: boolean; called: Called },
): boolean => {
  const path = name.normalize('NFC').toLowerCase();
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (FILES.some(pattern => pattern.test(base)) || PATHS.some(pattern => pattern.test(path)) || isCalled(path, called)) return true;

  const lines = change ? [...change.added, ...change.removed] : [];
  if (base === 'package.json' || base === 'cargo.toml') {
    if (file.status === 'D' || file.status === 'R' || unseen) return true;
    return !lines.every(line => (base === 'cargo.toml' ? harmlessCargoLine(line) : harmlessPackageLine(line, called.scripts)));
  }
  // A replaced module can stand in for the code under test or for the test library.
  if (base === 'go.mod' || base === 'go.work') return unseen || (change?.added.some(line => /=>|^\s*replace\b/.test(line)) ?? false);
  return false;
};
