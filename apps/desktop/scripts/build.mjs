// Puts together what the desktop app runs from, in stage/ and dist/. With --installer it also
// makes the installer of this system in release/. A Windows installer is made on Windows and a
// Mac one on a Mac, because the Node and the database library of this computer are packed.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const desktop = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(desktop, '../..');
const stage = path.join(desktop, 'stage');
const dist = path.join(desktop, 'dist');
const daemon = path.join(stage, 'apps', 'daemon', 'src');
const modules = path.join(stage, 'apps', 'daemon', 'node_modules');
/** Native or loading files beside themselves, so they stay as packages. */
const EXTERNAL = ['better-sqlite3', 'node-pty', '@vscode/tree-sitter-wasm'];

const run = (script, args, cwd) => execFileSync(process.execPath, [script, ...args], { cwd, stdio: 'inherit' });

/** A Node built against libraries of its system, as Homebrew's is, breaks once copied elsewhere. */
const shared = Object.entries(process.config.variables).filter(([name, value]) => name.startsWith('node_shared_') && value === true);
if (shared.length > 0) throw new Error('This Node needs libraries of its system. Install Node from nodejs.org, then build again.');

/** Whether a paid Apple certificate is at hand: as a file for GitHub, or by its name in the keychain of a Mac. */
const isMacSigned = process.platform === 'darwin' && Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

rmSync(stage, { recursive: true, force: true });
rmSync(dist, { recursive: true, force: true });
mkdirSync(daemon, { recursive: true });

const web = path.join(repo, 'apps', 'web');
run(path.join(web, 'node_modules', 'vite', 'bin', 'vite.js'), ['build'], web);
cpSync(path.join(web, 'dist'), path.join(stage, 'apps', 'web', 'dist'), { recursive: true });

const forDaemon = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: EXTERNAL,
  logLevel: 'warning',
  // Libraries written for CommonJS ask for `require`. A global one doesn't clash with a local one.
  banner: { js: "import { createRequire as __createRequire } from 'node:module';globalThis.require = __createRequire(import.meta.url);" },
};
await build({ ...forDaemon, entryPoints: [path.join(repo, 'apps', 'daemon', 'src', 'embedded.ts')], outfile: path.join(daemon, 'index.mjs') });
await build({ ...forDaemon, entryPoints: [path.join(repo, 'packages', 'brain', 'src', 'parse-worker.ts')], outfile: path.join(daemon, 'parse-worker.mjs') });
// The daemon starts its parser under this name.
writeFileSync(path.join(daemon, 'parse-worker.ts'), "import './parse-worker.mjs';\n");
writeFileSync(path.join(stage, 'apps', 'daemon', 'package.json'), JSON.stringify({ type: 'module' }));

const copyPackage = (from, name, parts) => {
  const source = realpathSync(path.join(repo, from, 'node_modules', name));
  for (const part of ['package.json', ...parts]) cpSync(path.join(source, part), path.join(modules, name, part), { recursive: true });
};
copyPackage('packages/db', 'better-sqlite3', ['lib', `prebuilds/${process.platform}-${process.arch}.node`]);
// On a Mac the signing finds both of them by itself, as it finds the database library and Node.
const shell = `prebuilds/${process.platform}-${process.arch}`;
copyPackage('packages/platform', 'node-pty', ['lib', ...(process.platform === 'win32' ? ['conpty.node', 'conpty'] : ['pty.node', 'spawn-helper']).map(file => `${shell}/${file}`)]);
// The package comes without this right, and in a signed app nothing can be changed any more.
if (process.platform !== 'win32') chmodSync(path.join(modules, 'node-pty', shell, 'spawn-helper'), 0o755);
copyPackage('packages/brain', '@vscode/tree-sitter-wasm', ['wasm']);

const node = path.join(stage, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
mkdirSync(path.dirname(node), { recursive: true });
copyFileSync(process.execPath, node);
chmodSync(node, 0o755);

copyFileSync(path.join(web, 'public', 'icon-512.png'), path.join(stage, 'icon.png'));
// For the menu bar of a Mac, drawn from icons/iconTemplate.svg. macOS colours an image with this name, and takes the
// larger one by itself on a sharp screen.
if (process.platform === 'darwin') for (const file of ['iconTemplate.png', 'iconTemplate@2x.png']) copyFileSync(path.join(desktop, 'icons', file), path.join(stage, file));

await build({
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  logLevel: 'warning',
  // The app has to know it: a Mac only lets a signed one replace itself.
  define: { IS_MAC_SIGNED: String(isMacSigned) },
  entryPoints: ['main', 'preload', 'pagePreload', 'previewPreload'].map(name => path.join(desktop, 'src', `${name}.ts`)),
  outdir: dist,
  outExtension: { '.js': '.cjs' },
});
// Runs in the window that reads videos, which has nothing but a browser.
await build({ bundle: true, platform: 'browser', format: 'iife', target: 'chrome140', logLevel: 'warning', entryPoints: [path.join(desktop, 'src', 'watchPage.ts')], outfile: path.join(dist, 'watchPage.js') });
for (const page of ['connect', 'preview', 'starting']) cpSync(path.join(desktop, 'src', page), dist, { recursive: true });
// The typeface of the page that the bar of the preview stands beside.
cpSync(path.join(desktop, '..', 'web', 'node_modules', '@fontsource-variable', 'geist', 'files', 'geist-latin-wght-normal.woff2'), path.join(dist, 'geist.woff2'));

if (process.argv.includes('--installer')) {
  const config = process.platform === 'darwin' && !isMacSigned ? 'electron-builder.unsigned.yml' : 'electron-builder.yml';
  run(path.join(desktop, 'node_modules', 'electron-builder', 'cli.js'), ['--config', config, '--publish', 'never'], desktop);
}
