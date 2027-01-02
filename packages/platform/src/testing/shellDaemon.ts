/** Opens a shell, types a line into it, prints what identifies it once the line has an answer, and waits to be killed. */
import type { ProcRef } from '@orc/contracts';
import { createPlatform } from '../platform.ts';

const [cwd, line] = process.argv.slice(2) as [string, string];
const platform = createPlatform();
let ref: ProcRef | undefined;
platform.onProcess(change => (ref = change.ref));
let screen = '';
const pty = await platform.openShell({
  cwd,
  columns: 120,
  rows: 30,
  onData: text => {
    const hadAnswer = /<\d+,\d+>/.test(screen);
    screen += text;
    if (text.includes('\x1b[c')) queueMicrotask(() => pty.write('\x1b[?1;2c'));
    if (!hadAnswer && /<\d+,\d+>/.test(screen)) console.log(JSON.stringify({ ref, screen }));
  },
});
pty.write(line);
