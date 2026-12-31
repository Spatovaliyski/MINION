import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { GateRunView } from '@orc/contracts';
import { openStore } from '@orc/db';
import type { Core } from '../core.ts';
import { cleanLogs, createLogHandler, logFolder, logPathOf } from './logs.ts';
import { createProjectRow } from './testing/merge-bench.ts';

let dataDir: string;
let store: Core['store'];
beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'orc-logs-'));
  mkdirSync(logFolder(dataDir), { recursive: true });
  store = openStore(path.join(dataDir, 'test.db'));
});
afterEach(() => {
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const readLog = (tail: number) => createLogHandler({ store })({ params: { id: 'run-1' }, query: { tail }, body: undefined } as never, {} as never) as { run: GateRunView; lines: string[]; truncated: boolean };

it('answers with the end of a log, without colours, secrets or the place where it lies', () => {
  createProjectRow(store, 'p', dataDir, 'manual');
  const logPath = logPathOf(dataDir, 'run-1');
  store.tx(w => {
    w.createTask({ id: 't', projectId: 'p', role: 'backend', title: 'T', brief: 'b', acceptance: 'a', priority: 0, createdAt: 1 });
    w.startGateRun({ id: 'run-1', taskId: 't', phase: 'verify', gate: 'test', sha: 'a'.repeat(40), configHash: 'h', startedAt: 1, logPath });
  });
  // It has just begun.
  expect(readLog(10)).toMatchObject({ lines: [], truncated: false });

  writeFileSync(logPath, `one\r\n\u001b[31mtwo\u001b[0m\nAuthorization: Bearer ${'x1'.repeat(20)}\n`);
  expect(readLog(10).lines).toEqual(['one', 'two', expect.not.stringContaining('x1x1')]);
  expect(readLog(2)).toMatchObject({ lines: ['two', expect.any(String)], truncated: true });
  expect(readLog(2).run).not.toHaveProperty('logPath');

  writeFileSync(logPath, `${'äöü line\n'.repeat(400_000)}the end\n`);
  const long = readLog(3);
  expect(long).toEqual({ run: expect.anything(), lines: ['äöü line', 'äöü line', 'the end'], truncated: true });

  rmSync(logPath);
  store.tx(w => w.finishGateRun('run-1', { status: 'passed', exitCode: 0, at: 2 }));
  expect(readLog(3)).toMatchObject({ lines: [expect.stringContaining('has been deleted')], truncated: true });
});

it('deletes old logs, and the oldest when there is too much', () => {
  const now = Date.now();
  const write = (name: string, days: number, size: number): void => {
    const file = path.join(logFolder(dataDir), name);
    writeFileSync(file, 'x'.repeat(size));
    utimesSync(file, new Date(now - days * 86_400_000), new Date(now - days * 86_400_000));
  };
  write('new.log', 0, 60);
  write('week.log', 7, 30);
  write('two-weeks.log', 14, 30);
  write('old.log', 31, 1);
  cleanLogs({ dataDir, clock: () => now });
  expect(readdirSync(logFolder(dataDir)).sort()).toEqual(['new.log', 'two-weeks.log', 'week.log']);
  cleanLogs({ dataDir, clock: () => now }, 100);
  expect(readdirSync(logFolder(dataDir)).sort()).toEqual(['new.log', 'week.log']);
  // The folder may not exist yet.
  rmSync(logFolder(dataDir), { recursive: true });
  cleanLogs({ dataDir, clock: () => now });
});
