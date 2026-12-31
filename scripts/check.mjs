// The quick check while working: types, package boundaries and the tests that the changes since
// the last commit can break, except the slowest, which the last line names. `pnpm test` runs
// everything, once for a finished piece of work. Never more than 8 processes work at once, and only
// one check on the whole PC, so that several sessions don't time each other out.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vitestConfig from '../vitest.config.ts';
import { waitForTurn } from './queue.mjs';

const root = path.resolve(import.meta.dirname, '..');
await waitForTurn('pnpm check');
const bin = (...parts) => path.join(root, 'node_modules', ...parts);
const VITEST = bin('vitest', 'vitest.mjs');
/** What the Claude SDK and Node print on every run. */
const NOISE = /^\(node:\d+\)|^\(Use `node/;
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

const changed = [...new Set([...git('ls-files', '-mo', '--exclude-standard'), ...git('diff', '--cached', '--name-only')])].filter(file => existsSync(path.join(root, file)));
/** Only sources: a changed setting of the workspace would otherwise count as a change of everything. */
const code = changed.filter(file => /^(packages|apps)\/[^/]+\/src\/.*\.(tsx?|mjs|scss|json)$/.test(file));
/** A file that runs as a program of its own is imported by nobody. Its tests are those of the file that starts it. */
const startersOf = file => {
  const folder = path.posix.dirname(file);
  return readdirSync(path.join(root, folder))
    .filter(name => name.endsWith('.ts') && readFileSync(path.join(root, folder, name), 'utf8').includes(`new URL('./${path.posix.basename(file)}'`))
    .map(name => `${folder}/${name}`);
};

const run = (name, args, cwd = root) =>
  new Promise(resolve => {
    const from = Date.now();
    const child = spawn(process.execPath, args, { cwd, windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    child.on('close', status => {
      console.log(`${status === 0 ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
      if (status !== 0) console.log(output.split('\n').filter(line => !NOISE.test(line)).join('\n').trim().split('\n').slice(-60).join('\n'));
      resolve(status === 0);
    });
  });

const packages = ['packages', 'apps'].flatMap(folder => readdirSync(path.join(root, folder)).map(name => path.join(root, folder, name))).filter(dir => existsSync(path.join(dir, 'tsconfig.json')));
const typecheck = async () => {
  const waiting = [...packages];
  const results = [];
  const worker = async () => {
    for (let dir = waiting.shift(); dir; dir = waiting.shift()) results.push(await run(`types ${path.basename(dir)}`, [bin('typescript', 'bin', 'tsc'), '-p', '.'], dir));
  };
  await Promise.all([worker(), worker(), worker()]);
  return results.every(Boolean);
};

/** The files of each test group, as `pnpm test` sees them. */
const groups = Object.fromEntries(vitestConfig.test.projects.flatMap(({ test }) => (test ? [[test.name, test.include]] : [])));
const DAEMON = 'apps/daemon/src/';
/** Every test of the whole daemon imports all of it, so for those the place of the change decides: `tasks/` and `tasks.test.ts`. */
const areas = [...new Set(code.filter(file => file.startsWith(DAEMON)).map(file => file.slice(DAEMON.length).split('/')[0].replace(/(\.test)?\.ts$/, '')))];
const isBeside = file => areas.some(area => file === `${DAEMON}${area}.test.ts`);
const isNear = file => isBeside(file) || areas.some(area => file.startsWith(`${DAEMON}${area}/`));
const near = [...groups.app.filter(isNear), ...groups.system.filter(isNear), ...groups.crash.filter(file => isBeside(file) || code.includes(file))];

const first = [typecheck(), run('package boundaries', ['scripts/check-boundaries.mjs'])];
const related = (name, workers, ...projects) =>
  run(name, [VITEST, 'related', '--run', '--passWithNoTests', '--maxWorkers', workers, ...projects.flatMap(project => ['--project', project]), ...code, ...code.flatMap(startersOf)]);
if (code.length > 0) first.push(related('quick tests', '5', 'unit', 'web'));
const results = await Promise.all(first);

// These start programs of their own, so they wait until the types are done.
const jobs = [];
const usesPrograms = code.some(file => file.startsWith('packages/'));
const workers = usesPrograms && near.length > 0 ? '4' : '8';
if (usesPrograms) jobs.push(related('tests with real programs', workers, 'system'));
if (near.length > 0) {
  const names = near.map(file => file.slice(DAEMON.length).replace('.test.ts', '')).join(', ');
  jobs.push(run(`app tests: ${names}`, [VITEST, 'run', '--maxWorkers', workers, '--project', 'app', '--project', 'system', '--project', 'crash', ...near]));
}
if ([...results, ...(await Promise.all(jobs))].includes(false)) process.exitCode = 1;

const left = [];
if (code.some(file => /^(packages|apps\/daemon)\//.test(file))) {
  for (const group of ['app', 'crash']) {
    const count = groups[group].filter(file => !near.includes(file)).length;
    if (count > 0) left.push(`${count} files of pnpm test:${group}`);
  }
}
const unchecked = changed.filter(file => !code.includes(file) && !/^docs\/|\.(md|png|webp)$/.test(file));
if (unchecked.length > 0) left.push(`anything for ${unchecked.join(', ')}`);
if (left.length > 0) console.log(`Not run: ${left.join('; ')}`);
