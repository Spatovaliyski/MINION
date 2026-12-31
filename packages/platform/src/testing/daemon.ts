/**
 * Stands in for the daemon in the crash test: starts one owned program, prints what it knows and waits
 * to be killed. Run directly by Node.
 */
import { createPlatform } from '../platform.ts';

const platform = createPlatform();
const run = platform.shell(process.argv[2]!, {
  cwd: process.cwd(),
  env: platform.minimalEnv(),
  owner: { kind: 'gate' },
});
run.onStdout(chunk => console.log(JSON.stringify({ ref: run.ref, pids: JSON.parse(Buffer.from(chunk).toString()) })));
setTimeout(() => {}, 60_000);
