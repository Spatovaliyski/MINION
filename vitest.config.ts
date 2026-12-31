import { globSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const all = globSync(['packages/*/src/**/*.test.ts', 'apps/daemon/src/**/*.test.ts', 'apps/desktop/src/**/*.test.ts'], { cwd: import.meta.dirname }).map(file => file.replaceAll('\\', '/'));
const text = (file: string) => readFileSync(`${import.meta.dirname}/${file}`, 'utf8');
const isCrash = (file: string) => /(^|\/)(crash|recovery)[^/]*\.test\.ts$/.test(file);
/** Starts a whole daemon, usually with real Git repositories. Found by its imports, so a new test needs no entry here. */
const isApp = (file: string) => file.startsWith('apps/') && /from '[^']*(testing\/|\/app\.ts)/.test(text(file));
/** Starts Git, a stand-in for an agent or other real programs, which takes about 0.1 s each on Windows. */
const isSystem = (file: string) => /createFixture|createPlatform|node:child_process|\/testing\/bench\.ts|\.\/setup\.ts/.test(text(file));

const crash = all.filter(isCrash);
const app = all.filter(file => !isCrash(file) && isApp(file));
const system = all.filter(file => !crash.includes(file) && !app.includes(file) && isSystem(file));
const unit = all.filter(file => ![crash, app, system].some(group => group.includes(file)));

const group = (name: string, include: string[], testTimeout: number) => ({ test: { name, include, environment: 'node' as const, testTimeout, globalSetup: [`${import.meta.dirname}/scripts/test-folder.ts`] } });

/** The disk of GitHub's Windows computers can take many seconds for what a database writes for good. */
const UNIT_TIMEOUT = process.env.CI ? 60_000 : 15_000;

/** From quick to slow. `pnpm check` runs what a change can break, `pnpm test` everything. */
export default defineConfig({
  test: { projects: ['apps/web', group('unit', unit, UNIT_TIMEOUT), group('system', system, 60_000), group('app', app, 120_000), group('crash', crash, 120_000)] },
});
