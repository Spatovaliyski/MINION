import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrammarName } from '../languages.ts';
import { DEFAULT_LIMITS } from '../limits.ts';
import { createParserHost, type ParserHost } from '../parser-host.ts';

/** Stands in for the program, so that crashes and silence can be played. */
const { workers, FakeWorker } = vi.hoisted(() => {
  const { EventEmitter } = process.getBuiltinModule('node:events');
  const workers: InstanceType<typeof FakeWorker>[] = [];
  class FakeWorker extends EventEmitter {
    pid = 1;
    exitCode = null;
    signalCode = null;
    sent: string[] = [];
    isEnded = false;
    constructor() {
      super();
      workers.push(this);
    }
    send({ text }: { text: string }) {
      this.sent.push(text);
    }
    kill() {
      this.isEnded = true;
      this.emit('exit', null, 'SIGTERM');
    }
  }
  return { workers, FakeWorker };
});
vi.mock('node:child_process', () => ({ fork: () => new FakeWorker() }));

const outline = (name: string) => ({ outline: { symbols: [], imports: [name], partial: false } });
const read = (host: ParserHost, text: string, grammar: GrammarName = 'go') => host.read(grammar, text);

beforeEach(() => {
  workers.length = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('createParserHost', () => {
  it('starts one worker when needed and gives answers in order', async () => {
    const host = createParserHost(DEFAULT_LIMITS);
    expect(workers).toHaveLength(0);
    const all = Promise.all([read(host, 'a'), read(host, 'b')]);
    workers[0]!.emit('message', outline('a'));
    workers[0]!.emit('message', { outline: null });
    expect(await all).toEqual([outline('a').outline, 'gave_up']);
    expect(workers).toHaveLength(1);
    await host.dispose();
    expect(workers[0]!.isEnded).toBe(true);
    expect(host.failure).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('blames a crash on the first file and gives the others a new worker', async () => {
    const host = createParserHost(DEFAULT_LIMITS);
    const all = Promise.all([read(host, 'bad'), read(host, 'b'), read(host, 'c')]);
    workers[0]!.emit('message', { error: 'Aborted()', isCrash: true });
    expect(workers[1]!.sent).toEqual(['b', 'c']);
    workers[0]!.emit('message', outline('too late'));
    workers[1]!.emit('message', outline('b'));
    workers[1]!.emit('message', outline('c'));
    expect(await all).toEqual(['gave_up', outline('b').outline, outline('c').outline]);
    expect(host.failure).toBe('The go parser failed: Aborted()');
  });

  it('ends a worker that says nothing', async () => {
    const host = createParserHost(DEFAULT_LIMITS);
    const first = read(host, 'hangs');
    const second = read(host, 'b');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await first).toBe('failed');
    expect(workers[0]!.isEnded).toBe(true);
    workers[1]!.emit('message', outline('b'));
    expect(await second).toEqual(outline('b').outline);
  });

  it('stays off after three failures', async () => {
    const host = createParserHost(DEFAULT_LIMITS);
    const all = Promise.all(['a', 'b', 'c', 'd', 'e'].map(text => read(host, text)));
    for (let i = 0; i < 3; i++) workers[i]!.emit('error', new Error('no wasm'));
    expect(await all).toEqual(['failed', 'failed', 'failed', 'failed', 'failed']);
    expect(await read(host, 'f')).toBe('failed');
    expect(workers).toHaveLength(3);
  });

  it('lets go of everything when asked to stop', async () => {
    const abort = new AbortController();
    const host = createParserHost(DEFAULT_LIMITS, abort.signal);
    const waiting = read(host, 'a');
    abort.abort();
    expect(await waiting).toBe('failed');
    expect(workers[0]!.isEnded).toBe(true);
    expect(host.failure).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
