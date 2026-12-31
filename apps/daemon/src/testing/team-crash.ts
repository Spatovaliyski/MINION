/**
 * The daemon of the team's crash test, run directly by Node. It ends itself, without any clean-up,
 * at the moment that its second argument names. Arguments: data folder, name of the moment, and what
 * the owner writes to the worker while it works, if anything.
 */
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { taskAddress, type Id, type Platform, type StoredEvent } from '@orc/contracts';
import { createFakeProvider } from '@orc/provider-fake';
import { startApp } from '../app.ts';
import { post } from '../tasks/post.ts';
import { testPlatform } from './bench.ts';
import { crashScripts } from './crash-scripts.ts';

const [, , dataDir, moment, message] = process.argv as [string, string, string, string, string?];
const crash = (): void => {
  // For the test: it was this and not a fault that ended the process.
  writeFileSync(path.join(dataDir, 'crashed'), moment);
  process.kill(process.pid, 'SIGKILL');
};

const isWorker = (event: StoredEvent): boolean => {
  const session = event.sessionId === null ? null : app.store.read.session(event.sessionId);
  return session?.taskId != null;
};
/** Right after the transaction of this event was stored. */
const EVENTS: Record<string, (event: StoredEvent) => boolean> = {
  'task created': event => event.type === 'task.created',
  dispatched: event => event.type === 'task.state' && event.payload.cause === 'dispatched',
  'folder named': event => event.type === 'task.updated' && event.payload.task.branch !== null,
  'turn started': event => event.type === 'turn.started' && isWorker(event),
  'file written': event => event.type === 'turn.tool' && isWorker(event) && event.payload.phase === 'end' && event.payload.name === 'Write',
  'result submitted': event => event.type === 'task.updated' && app.store.read.task(event.payload.task.id)?.submission !== null,
  'turn ended': event => event.type === 'turn.ended' && isWorker(event),
  'work stored': event => event.type === 'task.state' && event.payload.cause === 'submitted',
};
/** Right after this Git command has done its work. */
const COMMANDS: Record<string, (args: readonly string[]) => boolean> = {
  'folder made': args => args.includes('worktree') && args.includes('add'),
  committed: args => args.includes('commit'),
};

const real = testPlatform(dataDir);
const platform: Platform = {
  ...real,
  exec: async (file, args, options) => {
    const result = await real.exec(file, args, options);
    if (COMMANDS[moment]?.(args)) crash();
    return result;
  },
};
const writeToWorker = (body: string, taskId: Id, projectId: Id): void =>
  app.store.tx(w => void post(w, () => 'message-2', { key: 'to-the-worker', projectId, taskId, sender: 'owner', recipient: taskAddress(taskId), body, wakes: true }, Date.now()));
const make = (provider: 'claude' | 'codex') => createFakeProvider({ provider, scripts: crashScripts, delayScale: 0, signedInByDefault: true });
const app = await startApp(
  { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: dataDir },
  { platform, providers: () => ({ claude: make('claude'), codex: make('codex') }), log: (level, message, data) => void (level === 'error' && console.error(message, data)) },
);
app.store.subscribe(events => {
  const started = events.find(event => event.type === 'turn.started' && isWorker(event));
  // Not at once: this runs inside the call that started the turn.
  if (message && started?.type === 'turn.started') setImmediate(() => writeToWorker(message, started.payload.taskId as Id, started.projectId as Id));
  if (events.some(event => EVENTS[moment]?.(event))) crash();
});
if (moment === 'in the setup') {
  setInterval(() => {
    const [task] = app.store.read.tasks({});
    if (task?.worktree && existsSync(path.join(task.worktree, 'setup.log'))) crash();
  }, 20);
}
