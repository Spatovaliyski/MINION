/**
 * The daemon of the crash test, run directly by Node: it is killed in the middle of a turn. Its agent
 * starts a real program of three processes. The last one survives the death of the daemon.
 * Arguments: data folder.
 */
import { startApp } from '../app.ts';
import { withRealProgram } from './real-program.ts';
import { testPlatform } from './bench.ts';

const dataDir = process.argv[2] as string;
const platform = testPlatform(dataDir);
const app = await startApp(
  { port: 0, webPort: null, dataDir, demo: false, open: 'none', webDist: dataDir },
  { platform, providers: () => withRealProgram(platform, pids => process.send?.({ pids })), log: (level, message) => void (level === 'error' && console.error(message)) },
);
process.send?.({ port: app.port, link: app.newLink() });
