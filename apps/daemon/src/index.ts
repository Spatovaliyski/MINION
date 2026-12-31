import { createInterface } from 'node:readline';
import { OrcError } from '@orc/contracts';
import { createPlatform } from '@orc/platform';
import { startApp } from './app.ts';
import { HELP, readConfig, type Config } from './config.ts';
import { quietExpectedWarnings } from './warnings.ts';

quietExpectedWarnings();

const fail = (error: unknown): never => {
  if (error instanceof OrcError) {
    const { pid, port } = (error.details ?? {}) as { pid?: number; port?: number };
    console.error(error.message + (error.code === 'conflict' && port ? ` (process ${pid}, port ${port})` : ''));
  } else if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(`${(error as Error).message}\nAnother program uses this port. Choose one with --port`);
  } else {
    console.error(error);
  }
  process.exit(1);
};

const main = async (config: Config): Promise<void> => {
  const platform = createPlatform(config.dataDir ? { dataDir: config.dataDir } : {});
  const app = await startApp(config, { platform });

  const openLink = async () => {
    const link = app.newLink();
    if (config.open === 'browser') {
      try {
        return await platform.openUrl(link);
      } catch {
        console.log('The browser could not be opened.');
      }
    }
    // The link works once and for a minute. It must not end up in the log file.
    console.log(`Open this on this computer within a minute: ${link}`);
  };
  await openLink();
  if (process.stdin.isTTY) {
    console.log('Press Enter for a new link, Ctrl+C to stop');
    createInterface({ input: process.stdin }).on('line', () => void openLink());
  }

  let asked = false;
  const quit = () => {
    // A second Ctrl+C doesn't wait for agents to end.
    if (asked) process.exit(1);
    asked = true;
    console.log('Stopping');
    void app.stop().then(() => process.exit(0));
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, quit);
};

try {
  const config = readConfig(process.argv.slice(2), process.env);
  if (config) await main(config);
  else console.log(HELP);
} catch (error) {
  fail(error);
}
