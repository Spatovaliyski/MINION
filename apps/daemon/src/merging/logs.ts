import { closeSync, fstatSync, openSync, readdirSync, readSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Ms } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import type { Handler } from '../http/routes.ts';
import { redact } from '../redact.ts';
import { needTask } from '../tasks/steps.ts';

/** Long enough to look into a failure after a holiday. */
const KEEP_MS: Ms = 30 * 24 * 3_600_000;
/** One log can have 20 MB, and a busy day has hundreds. */
const KEEP_BYTES = 1024 ** 3;
/** More than the longest answer needs, unless its lines are very long. */
const READ_BYTES = 2 * 1024 ** 2;

export const logFolder = (dataDir: string): string => path.join(dataDir, 'logs', 'gates');
export const logPathOf = (dataDir: string, runId: string): string => path.join(logFolder(dataDir), `${runId}.log`);

/** The end of a file that may still be growing. Null when it is gone. */
export const readEnd = (file: string, max = READ_BYTES): { text: string; whole: boolean } | null => {
  let handle: number;
  try {
    handle = openSync(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const { size } = fstatSync(handle);
    const from = Math.max(0, size - max);
    const bytes = Buffer.alloc(size - from);
    const read = readSync(handle, bytes, 0, bytes.length, from);
    const text = bytes.toString('utf8', 0, read);
    // The first line was probably cut, perhaps in the middle of a character.
    return { text: from === 0 ? text : text.slice(text.indexOf('\n') + 1), whole: from === 0 };
  } finally {
    closeSync(handle);
  }
};

export const createLogHandler = ({ store }: Pick<Core, 'store'>): Handler<'gateRunLog'> => ({ params: { id }, query: { tail } }) => {
  const { logPath, ...run } = need(store.read.gateRun(id), 'gate run');
  needTask(store.read, run.taskId);
  const end = readEnd(logPath);
  if (!end) return { run, lines: run.status === 'running' ? [] : ['[This log has been deleted. Logs are kept for 30 days.]'], truncated: run.status !== 'running' };
  const lines = redact(stripVTControlCharacters(end.text)).split(/\r*\n/);
  if (lines.at(-1) === '') lines.pop();
  return { run, lines: lines.slice(-tail), truncated: !end.whole || lines.length > tail };
};

/** Deletes logs that are old, and the oldest ones when all together take too much room. The results stay in the database. */
export const cleanLogs = ({ dataDir, clock }: Pick<Core, 'dataDir' | 'clock'>, keepBytes = KEEP_BYTES): void => {
  const folder = logFolder(dataDir);
  const files = (statSync(folder, { throwIfNoEntry: false }) ? readdirSync(folder) : [])
    .flatMap(name => {
      const file = path.join(folder, name);
      const info = statSync(file, { throwIfNoEntry: false });
      return info?.isFile() ? [{ file, at: info.mtimeMs, size: info.size }] : [];
    })
    .sort((a, b) => b.at - a.at);
  let total = 0;
  for (const { file, at, size } of files) {
    total += size;
    if (at >= clock() - KEEP_MS && total <= keepBytes) continue;
    try {
      rmSync(file);
    } catch {
      // On Windows a file that somebody reads can't be deleted. The next round gets it.
    }
  }
};
