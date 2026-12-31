import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { OrcError, type Log } from '@orc/contracts';
import { redact } from './redact.ts';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** For a log line. The stack only for what nobody expected. */
export const describeError = (error: unknown): Record<string, unknown> =>
  error instanceof OrcError
    ? { code: error.code, message: error.message }
    : error instanceof Error
      ? { message: error.message, stack: error.stack }
      : { message: String(error) };

/** Writes to the console and to logs/daemon.log. Everything passes the redaction, also what adapters log. */
export const createLog = (dataDir: string): Log => {
  const file = path.join(dataDir, 'logs', 'daemon.log');
  mkdirSync(path.dirname(file), { recursive: true });
  let size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  return (level, message, data) => {
    const line = redact(`${new Date().toISOString()} ${level.toUpperCase()} ${message}${data ? ` ${JSON.stringify(data)}` : ''}`);
    console[level === 'info' ? 'log' : level](line);
    try {
      if (size > MAX_LOG_BYTES) {
        renameSync(file, `${file}.old`);
        size = 0;
      }
      appendFileSync(file, `${line}\n`);
      size += line.length + 1;
    } catch {
      // A full disk must not stop the daemon from saying so on the console.
    }
  };
};
