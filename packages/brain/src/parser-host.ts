import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { GrammarName } from './languages.ts';
import type { IndexLimits } from './limits.ts';
import type { Outline } from './tree-sitter.ts';

export interface ParseRequest {
  grammar: GrammarName;
  text: string;
  limits: IndexLimits;
}
export type ParseReply = { outline: Outline | null } | { error: string; isCrash: boolean };

/** gave_up: this text is too much for the grammar, now and later. failed: another try can work. */
export type ParseResult = Outline | 'gave_up' | 'failed';

export interface ParserHost {
  /** Never throws. Several requests may wait at once, which spares a round trip for each file. */
  read(grammar: GrammarName, text: string): Promise<ParseResult>;
  /** Why files were read with the line parser although a grammar exists. For the owner and the log. */
  readonly failure: string | null;
  /** Ends the worker, which also gives its memory back. */
  dispose(): Promise<void>;
}

/** Only for a parser that hangs. The slowest text found while testing took 2 s, and 23 s on a computer under full load. */
const TIMEOUT_MS = 120_000;
/** Without a limit, a broken installation would start a worker for every file. */
const MAX_FAILURES = 3;
/** In characters. Larger files are data more often than code. */
const MAX_PARSE = 300_000;

interface Waiting {
  request: ParseRequest;
  resolve(result: ParseResult): void;
}

/** Resolves when the program is gone, also when it never started. */
const endOf = (child: ChildProcess): Promise<void> =>
  new Promise(resolve => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
  });

/**
 * Runs tree-sitter in a program of its own, started when the first file needs it. Whatever a
 * file does to the parser, the daemon keeps answering, and a crash or hang ends only this worker.
 * A thread is not enough: V8 once crashed while it ended a thread with wasm in it, and took
 * the whole process along.
 */
export function createParserHost(limits: IndexLimits, signal?: AbortSignal): ParserHost {
  /** In the order they were sent. The worker is busy with the first one. */
  const waiting: Waiting[] = [];
  const ending: Promise<unknown>[] = [];
  let worker: ChildProcess | null = null;
  let timer: NodeJS.Timeout | undefined;
  let failures = 0;
  let failure: string | null = null;

  const isOff = (): boolean => failures >= MAX_FAILURES || signal?.aborted === true;

  const watch = (): void => {
    clearTimeout(timer);
    if (waiting.length > 0) timer = setTimeout(() => fail(`No answer after ${TIMEOUT_MS / 1000} seconds`, false), TIMEOUT_MS);
  };

  const start = (): ChildProcess => {
    const started = fork(fileURLToPath(new URL('./parse-worker.ts', import.meta.url)), {
      // Not the loaders and debug port of the daemon.
      execArgv: [],
      // The wasm runtime prints when it aborts. The reply says the same.
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'advanced',
      windowsHide: true,
    });
    // A worker that was given up can still speak, but nobody may listen.
    const isCurrent = (): boolean => worker === started;
    started.on('message', message => {
      const reply = message as ParseReply;
      if (!isCurrent()) return;
      if ('error' in reply) return fail(reply.error, reply.isCrash);
      waiting.shift()?.resolve(reply.outline ?? 'gave_up');
      watch();
    });
    started.on('error', error => {
      if (isCurrent()) fail(error.message, false);
    });
    started.on('exit', (code, signal) => {
      if (isCurrent()) fail(`The worker ended with ${signal ?? `code ${code}`}`, false);
    });
    return started;
  };

  const stop = (): void => {
    clearTimeout(timer);
    const old = worker;
    // First, because ending it also reports an exit.
    worker = null;
    if (old) ending.push(endOf(old));
  };

  /** The first request is to blame. The others get a new worker, because the state of this one can't be trusted. */
  const fail = (error: string, isCrash: boolean): void => {
    stop();
    failures++;
    const blamed = waiting.shift();
    failure = `The ${blamed?.request.grammar ?? ''} parser failed: ${error}`;
    blamed?.resolve(isCrash ? 'gave_up' : 'failed');
    if (isOff()) giveUp();
    else if (waiting.length > 0) {
      worker = start();
      for (const { request } of waiting) worker.send(request);
      watch();
    }
  };

  const giveUp = (): void => {
    stop();
    for (const { resolve } of waiting.splice(0)) resolve('failed');
  };
  signal?.addEventListener('abort', giveUp, { once: true });

  return {
    get failure() {
      return failure;
    },
    read(grammar, text) {
      if (text.length > MAX_PARSE) return Promise.resolve('gave_up');
      if (isOff()) return Promise.resolve('failed');
      return new Promise(resolve => {
        const request: ParseRequest = { grammar, text, limits };
        waiting.push({ request, resolve });
        (worker ??= start()).send(request);
        if (waiting.length === 1) watch();
      });
    },
    async dispose() {
      signal?.removeEventListener('abort', giveUp);
      giveUp();
      await Promise.all(ending);
    },
  };
}
