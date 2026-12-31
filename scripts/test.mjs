// `pnpm test`: every test, or those of the given arguments, once no other large run is going.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { waitForTurn } from './queue.mjs';

const root = path.resolve(import.meta.dirname, '..');
await waitForTurn('pnpm test');
const child = spawn(process.execPath, [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--maxWorkers', '8', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
child.on('close', code => (process.exitCode = code ?? 1));
