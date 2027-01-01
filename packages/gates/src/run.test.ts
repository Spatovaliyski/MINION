import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createPlatform } from '@orc/platform';
import { APP_SLUG, type GateDef, type ProcessChange } from '@orc/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createMachineLock } from './lock.ts';
import { createGates, createSetup, judgeGate, runGateChecked, type GateResult } from './index.ts';

const platform = createPlatform();
let root: string;
let work: string;
let lockPath: string;
let runs = 0;
const strays = new Set<number>();

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'orc gate čšž Жук 猫-'));
  work = path.join(root, 'my work tree ž');
  mkdirSync(work);
  lockPath = path.join(root, 'exclusive.lock');
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterEach(() => {
  for (const pid of strays) if (alive(pid)) process.kill(pid, 'SIGKILL');
  strays.clear();
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A real command line that runs a script file whose name needs quoting. */
const script = (source: string): string => {
  const file = path.join(work, `scrípt ${++runs} 猫.cjs`);
  writeFileSync(file, source);
  return `"${process.execPath}" "${file}"`;
};

const def = (run: string, more: Partial<GateDef> = {}): GateDef => ({ name: 'unit', run, timeoutSec: 60, exclusive: false, beforeReview: true, ...more });

const start = (gate: GateDef, more: { signal?: AbortSignal; env?: Record<string, string>; maxLogBytes?: number } = {}) => {
  const logPath = path.join(root, 'logs ž', `${++runs}.log`);
  const gates = createGates({ platform, lockPath, ...(more.maxLogBytes === undefined ? {} : { maxLogBytes: more.maxLogBytes }) });
  const result = gates.run(gate, {
    gateRunId: `g${runs}`,
    cwd: work,
    env: more.env ?? platform.minimalEnv(),
    logPath,
    signal: more.signal ?? new AbortController().signal,
  });
  return { result, logPath, log: () => readFileSync(logPath, 'utf8') };
};

const readPids = async (file: string): Promise<number[]> => {
  for (let i = 0; i < 400 && !existsSync(file); i++) await sleep(25);
  await sleep(50);
  const pids = JSON.parse(readFileSync(file, 'utf8')) as number[];
  for (const pid of pids) strays.add(pid);
  return pids;
};

/** Writes the pids of itself and a detached grandchild to `file`. */
const tree = (file: string, stay: boolean) => `
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  console.log('started');
  require('fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, child.pid]));
  ${stay ? 'setTimeout(() => {}, 60000);' : ''}
`;

describe('run', () => {
  it('reports a pass and keeps the log', async () => {
    const run = start(def(script(`console.log('hello čšž'); console.error('to stderr'); console.log(process.cwd())`)));
    const result = await run.result;
    expect(result).toMatchObject({ status: 'passed', exitCode: 0 });
    for (const text of [result.tail, run.log()]) {
      expect(text).toContain('hello čšž');
      expect(text).toContain('to stderr');
      expect(text).toContain('my work tree ž');
    }
  });

  it('reports the exit code of a failure', async () => {
    expect(await start(def(script(`console.log('bad'); process.exit(3)`))).result).toMatchObject({ status: 'failed', exitCode: 3 });
  });

  it('fails a command that does not exist', async () => {
    const result = await start(def('no-such-program-orc')).result;
    expect(result.status).toBe('failed');
    expect(result.tail).toContain('no-such-program-orc');
  });

  it('fails when the folder does not exist, and says so', async () => {
    const gates = createGates({ platform, lockPath });
    const result = await gates.run(def('echo hi'), {
      gateRunId: 'g',
      cwd: path.join(root, 'gone'),
      env: {},
      logPath: path.join(root, 'gone.log'),
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ status: 'failed', exitCode: null });
    expect(result.tail).toContain('does not exist');
  });

  it('gives the command no secrets of a provider or of this app', async () => {
    process.env.ORC_SECRET_FOR_TEST = 'leak-own';
    try {
      const run = start(def(script(`console.log(JSON.stringify(process.env))`)), {
        env: {
          ...platform.minimalEnv(),
          ANTHROPIC_API_KEY: 'leak-1',
          claude_code_oauth_token: 'leak-2',
          OPENAI_API_KEY: 'leak-3',
          CODEX_HOME: 'leak-4',
          ORC_TOKEN: 'leak-5',
          [`${APP_SLUG}_token`]: 'leak-6',
          PROJECT_FLAG: 'kept',
        },
      });
      const result = await run.result;
      expect(result.status).toBe('passed');
      expect(run.log()).not.toContain('leak-');
      expect(run.log()).toContain('"PROJECT_FLAG":"kept"');
      expect(run.log()).toContain('"CI":"true"');
    } finally {
      delete process.env.ORC_SECRET_FOR_TEST;
    }
  });

  it('closes standard input, so a prompt cannot hang the gate', async () => {
    const run = start(def(script(`process.stdin.resume(); process.stdin.on('end', () => console.log('no input'))`)));
    expect((await run.result).tail).toContain('no input');
  });

  it('keeps characters whole that arrive in pieces, also with both streams mixed', async () => {
    const run = start(
      def(
        script(`
          const bytes = Buffer.from('žЖ猫🙂');
          let i = 0;
          const step = () => {
            if (i === bytes.length) return process.stdout.write('\\n');
            process.stdout.write(bytes.subarray(i, i + 1));
            process.stderr.write('.');
            i++;
            setTimeout(step, 15);
          };
          step();
        `),
      ),
    );
    const result = await run.result;
    expect(result.tail).toContain('žЖ猫🙂');
    expect(result.tail).not.toContain('�');
    expect(run.log()).not.toContain('�');
  });

  it('keeps the last 200 lines of huge output and caps the log', async () => {
    const run = start(
      def(
        script(`
          let i = 0;
          const write = () => {
            while (i < 200000) if (!process.stdout.write('line ' + (i++) + ' ' + '猫'.repeat(20) + '\\n')) return process.stdout.once('drain', write);
            process.stdout.write('x'.repeat(3000000) + 'END\\n');
          };
          write();
        `),
      ),
      { maxLogBytes: 100_000 },
    );
    const result = await run.result;
    const lines = result.tail.split('\n');
    expect(result.status).toBe('passed');
    expect(lines).toHaveLength(200);
    expect(lines.at(-1)!.endsWith('END')).toBe(true);
    expect(lines.at(-1)!.length).toBeLessThanOrEqual(2001);
    expect(lines[0]).toMatch(/^line 199801 /);
    const log = run.log();
    expect(statSync(run.logPath).size).toBeLessThan(100_000 + 200 * 100 + 10_000);
    expect(log.startsWith('line 0 ')).toBe(true);
    expect(log).toContain('left out');
    expect(log).toContain('END');
    expect(log).not.toContain('�');
  });

  it('strips colours and overwritten progress from the tail', async () => {
    const run = start(def(script(`process.stdout.write('\\u001b[31mred\\u001b[0m\\r\\n10%\\r50%\\rdone\\n')`)));
    expect((await run.result).tail).toBe('red\ndone');
  });

  it('stops the whole tree of a gate that hangs', async () => {
    const pidFile = path.join(root, 'hang.json');
    const run = start(def(script(tree(pidFile, true)), { timeoutSec: 5 }));
    const pids = await readPids(pidFile);
    const result = await run.result;
    expect(result).toMatchObject({ status: 'timeout', exitCode: null });
    expect(result.tail).toContain('started');
    expect(result.tail).toContain('5 s');
    expect(pids.map(alive)).toEqual([false, false]);
  }, 45_000);

  it('stops the whole tree on abort', async () => {
    const pidFile = path.join(root, 'abort.json');
    const controller = new AbortController();
    const run = start(def(script(tree(pidFile, true))), { signal: controller.signal });
    const pids = await readPids(pidFile);
    controller.abort();
    expect(await run.result).toMatchObject({ status: 'aborted', exitCode: null });
    expect(pids.map(alive)).toEqual([false, false]);
  }, 45_000);

  it('does not start when already aborted', async () => {
    const marker = path.join(root, 'ran');
    const run = start(def(script(`require('fs').writeFileSync(${JSON.stringify(marker)}, '')`)), { signal: AbortSignal.abort() });
    expect(await run.result).toMatchObject({ status: 'aborted', exitCode: null });
    expect(existsSync(marker)).toBe(false);
  });

  it('leaves nothing running behind a gate that passed', async () => {
    const pidFile = path.join(root, 'left.json');
    const run = start(def(script(tree(pidFile, false))));
    const pids = await readPids(pidFile);
    expect((await run.result).status).toBe('passed');
    expect(pids.map(alive)).toEqual([false, false]);
  }, 45_000);

  it('records the gate as an owned process', async () => {
    const changes: ProcessChange[] = [];
    const stop = platform.onProcess(change => changes.push(change));
    await start(def('echo hi')).result;
    stop();
    expect(changes[0]).toMatchObject({ change: 'started', owner: { kind: 'gate', gateRunId: `g${runs}` } });
    expect(changes[1]).toMatchObject({ change: 'exited' });
  });
});

describe('setup', () => {
  const setUp = (setup: string | null, more: { setupTimeoutSec?: number; signal?: AbortSignal; env?: Record<string, string> } = {}) => {
    const logPath = path.join(root, 'logs ž', `${++runs}.log`);
    const result = createSetup({ platform })(
      { setup, setupTimeoutSec: more.setupTimeoutSec ?? 60 },
      { cwd: work, env: more.env ?? platform.minimalEnv(), logPath, signal: more.signal ?? new AbortController().signal },
    );
    return { result, logPath, log: () => readFileSync(logPath, 'utf8') };
  };

  it('has nothing to do without a command', async () => {
    const run = setUp(null);
    expect(await run.result).toBeNull();
    expect(existsSync(run.logPath)).toBe(false);
  });

  it('runs in the worktree without secrets, as a process of its own kind', async () => {
    const changes: ProcessChange[] = [];
    const stop = platform.onProcess(change => changes.push(change));
    const run = setUp(script(`console.log(process.cwd(), JSON.stringify(process.env))`), { env: { ...platform.minimalEnv(), CODEX_HOME: 'leak', PROJECT_FLAG: 'kept' } });
    expect(await run.result).toMatchObject({ status: 'passed', exitCode: 0 });
    stop();
    expect(run.log()).toContain('my work tree ž');
    expect(run.log()).toContain('"PROJECT_FLAG":"kept"');
    expect(run.log()).not.toContain('leak');
    expect(changes.map(change => (change.change === 'started' ? change.owner : null))).toEqual([{ kind: 'setup' }, null]);
  });

  it('reports a failure with the end of the output', async () => {
    const result = await setUp(script(`console.error('no such package'); process.exit(7)`)).result;
    expect(result).toMatchObject({ status: 'failed', exitCode: 7 });
    expect(result!.tail).toContain('no such package');
  });

  it('ends a setup that hangs, with everything it started', async () => {
    const pidFile = path.join(root, 'setup-hang.json');
    const run = setUp(script(tree(pidFile, true)), { setupTimeoutSec: 5 });
    const pids = await readPids(pidFile);
    const result = await run.result;
    expect(result).toMatchObject({ status: 'timeout', exitCode: null });
    expect(result!.tail).toContain('The setup took longer than 5 s');
    expect(pids.map(alive)).toEqual([false, false]);
  }, 45_000);

  it('can be aborted', async () => {
    const result = await setUp('echo hi', { signal: AbortSignal.abort() }).result;
    expect(result).toMatchObject({ status: 'aborted', exitCode: null });
    expect(result!.tail).toContain('The setup was stopped');
  });
});

describe('exclusive gates', () => {
  it('say when they begin and stop to wait for another one', async () => {
    const gates = createGates({ platform, lockPath });
    const release = await createMachineLock(lockPath).acquire(new AbortController().signal);
    const said: boolean[] = [];
    const options = (name: string) => ({ gateRunId: 'g', cwd: work, env: platform.minimalEnv(), logPath: path.join(root, `${name}.log`), signal: new AbortController().signal, onQueue: (isWaiting: boolean) => void said.push(isWaiting) });
    const result = gates.run(def('echo hi', { exclusive: true }), options('queued'));
    expect(said).toEqual([true]);
    release!();
    expect(await result).toMatchObject({ status: 'passed' });
    expect(said).toEqual([true, false]);
    await gates.run(def('echo hi', { exclusive: true }), options('free'));
    expect(said).toEqual([true, false]);
  });

  const stamped = (file: string) =>
    script(`
      const fs = require('fs');
      fs.appendFileSync(${JSON.stringify(file)}, 'in ');
      setTimeout(() => fs.appendFileSync(${JSON.stringify(file)}, 'out '), 700);
    `);

  it('never overlap, even from two gate runners', async () => {
    const file = path.join(root, 'order.txt');
    const gate = def(stamped(file), { exclusive: true });
    const results = await Promise.all([start(gate).result, start(gate).result, start(gate).result]);
    expect(results.map(result => result.status)).toEqual(['passed', 'passed', 'passed']);
    expect(readFileSync(file, 'utf8')).toBe('in out in out in out ');
  }, 45_000);

  it('can be aborted while waiting', async () => {
    const holder = new AbortController();
    const pidFile = path.join(root, 'holder.json');
    const first = start(def(script(tree(pidFile, true)), { exclusive: true }), { signal: holder.signal });
    await readPids(pidFile);
    const waiter = new AbortController();
    const second = start(def('echo second', { exclusive: true }), { signal: waiter.signal });
    await sleep(500);
    waiter.abort();
    expect(await second.result).toMatchObject({ status: 'aborted', exitCode: null });
    expect(second.log()).toContain('Waiting');
    holder.abort();
    await first.result;
  }, 45_000);

  it('waits for another process that holds the lock, and goes on when it dies', async () => {
    const holderFile = path.join(root, 'holder.mjs');
    const lockModule = pathToFileURL(path.join(import.meta.dirname, 'lock.ts')).href;
    writeFileSync(holderFile, `const { createMachineLock } = await import(${JSON.stringify(lockModule)});
      await createMachineLock(${JSON.stringify(lockPath)}).acquire(new AbortController().signal);
      console.log('held'); setTimeout(() => {}, 60000);`);
    const other = spawn(process.execPath, [holderFile], { stdio: ['ignore', 'pipe', 'inherit'] });
    strays.add(other.pid!);
    await new Promise(resolve => other.stdout.once('data', resolve));
    let done = false;
    const run = start(def('echo after', { exclusive: true }));
    void run.result.then(() => (done = true));
    await sleep(1200);
    expect(done).toBe(false);
    other.kill('SIGKILL');
    expect((await run.result).status).toBe('passed');
  }, 45_000);

  it('still run when something wrote into the lock file', async () => {
    const file = path.join(root, 'spoiled.lock');
    writeFileSync(file, 'garbage '.repeat(200));
    const release = await createMachineLock(file).acquire(new AbortController().signal);
    expect(release).not.toBeNull();
    const second = new AbortController();
    setTimeout(() => second.abort(), 600);
    expect(await createMachineLock(file).acquire(second.signal)).toBeNull();
    release!();
  });

  it('do not hold back ordinary gates', async () => {
    const holder = new AbortController();
    const pidFile = path.join(root, 'holder2.json');
    const first = start(def(script(tree(pidFile, true)), { exclusive: true }), { signal: holder.signal });
    await readPids(pidFile);
    expect((await start(def('echo free')).result).status).toBe('passed');
    holder.abort();
    await first.result;
  }, 45_000);
});

describe('the worktree check', () => {
  const passed: GateResult = { status: 'passed', exitCode: 0, tail: 'ok' };
  const clean = { head: 'a'.repeat(40), dirty: [] };

  it('keeps a pass only when nothing moved', () => {
    expect(judgeGate(passed, clean, clean)).toEqual(passed);
    const moved = judgeGate(passed, clean, { head: 'b'.repeat(40), dirty: [] });
    expect(moved).toMatchObject({ status: 'failed', exitCode: 0 });
    expect(moved.tail).toContain('HEAD');
    const dirtied = judgeGate(passed, clean, { ...clean, dirty: ['src/a.ts'] });
    expect(dirtied.status).toBe('failed');
    expect(dirtied.tail).toContain('src/a.ts');
    expect(judgeGate(passed, { ...clean, dirty: ['x'] }, clean).status).toBe('failed');
  });

  it('leaves other outcomes as they were', () => {
    const timeout: GateResult = { status: 'timeout', exitCode: null, tail: '' };
    expect(judgeGate(timeout, clean, { ...clean, dirty: ['a'] }).status).toBe('timeout');
  });

  it('runs a gate between two looks at the worktree', async () => {
    const changed = path.join(work, 'made-by-gate.txt');
    const gate = def(script(`require('fs').writeFileSync(${JSON.stringify(changed)}, 'x')`));
    const logPath = path.join(root, 'checked.log');
    const options = { gateRunId: 'c', cwd: work, env: platform.minimalEnv(), logPath, signal: new AbortController().signal };
    const snapshot = async () => ({ head: clean.head, dirty: existsSync(changed) ? ['made-by-gate.txt'] : [] });
    const result = await runGateChecked(createGates({ platform, lockPath }), gate, options, snapshot);
    expect(result).toMatchObject({ status: 'failed', exitCode: 0 });
    expect(readFileSync(logPath, 'utf8')).toContain('made-by-gate.txt');
    await expect(runGateChecked(createGates({ platform, lockPath }), gate, options, snapshot)).rejects.toMatchObject({ code: 'conflict' });
  });
});
