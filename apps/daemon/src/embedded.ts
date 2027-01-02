import type { ToDaemon } from '@orc/contracts';
import { createPlatform } from '@orc/platform';
import { startApp } from './app.ts';
import { readConfig } from './config.ts';
import { lookThrough } from './looking.ts';
import { serveParent, type Parent } from './parent.ts';
import { quietExpectedWarnings } from './warnings.ts';
import { watchThrough } from './watching.ts';

// The entry of the daemon inside the desktop app. It takes its settings from the environment only,
// prints no link and speaks to the app over Node's IPC channel.
quietExpectedWarnings();

const parent: Parent = {
  send: message => {
    // Once the parent is gone there is nobody to tell.
    if (process.connected) process.send?.(message);
  },
  onMessage: listener => process.on('message', message => listener(message as ToDaemon)),
  onGone: listener => process.on('disconnect', listener),
};

if (!process.send) {
  console.error('This file is started by the desktop app. Use pnpm start instead');
  process.exit(1);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.disconnect());

await serveParent(
  parent,
  () => {
    const config = { ...readConfig([], process.env)!, open: 'none' as const };
    return startApp(config, { platform: createPlatform(config.dataDir ? { dataDir: config.dataDir } : {}), looking: lookThrough(parent), watching: watchThrough(parent), onNewer: version => parent.send({ type: 'newer', version }) });
  },
  code => process.exit(code),
);
