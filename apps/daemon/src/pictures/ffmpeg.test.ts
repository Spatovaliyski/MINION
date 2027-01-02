import { EventEmitter } from 'node:events';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SIGN_SIDE, type Platform } from '@orc/contracts';
import { findFfmpeg, watchWithFfmpeg } from './ffmpeg.ts';

// This only checks how it is started and what is made of its answers: the tests don't need a real one.
type Run = { stdout?: Uint8Array; code?: number; stderr?: string; hangs?: boolean };
const startWith = (runs: Run[], options = {}) => {
  const kill = vi.fn();
  const spawn = vi.fn((_exe: string, _args: string[], _options: object) => {
    const { stdout, code = 0, stderr, hangs } = runs.shift()!;
    const end = new EventEmitter();
    kill.mockImplementation(async () => void end.emit('exit', { code: null }));
    const exit = new Promise(done => end.once('exit', done));
    return {
      stdin: { end: () => {} },
      onStdout: (take: (chunk: Uint8Array) => void) => stdout && queueMicrotask(() => take(stdout)),
      onStderr: (take: (chunk: Uint8Array) => void) => stderr && take(Buffer.from(stderr)),
      exit,
      kill,
      ...(hangs ? {} : (setTimeout(() => end.emit('exit', { code }), 5), {})),
    };
  });
  const platform = { spawn, minimalEnv: () => ({ A: 'b' }) } as unknown as Pick<Platform, 'spawn' | 'minimalEnv'>;
  return { watching: watchWithFfmpeg(platform, '/bin/ffmpeg', '/data', options), spawn, kill };
};
const wanted = { file: '/data/videos/x', type: 'video/mp4' as const, fromMs: 220_000, toMs: 221_000, moments: 9 };
/** Twenty a second: white, and black for two of them. */
const frames = Buffer.concat(Array.from({ length: 20 }, (_, i) => Buffer.alloc(SIGN_SIDE ** 2 * 4, i === 8 || i === 9 ? 0 : 255)));

describe('findFfmpeg', () => {
  it('looks only in the folders of PATH', () => {
    const [here, there] = [path.resolve('/a'), path.resolve('/b')];
    const env = { Path: ['.', '', 'bin', here, there].join(path.delimiter) };
    expect(findFfmpeg(env, file => String(file) === path.join(there, 'ffmpeg'))).toBe(path.join(there, 'ffmpeg'));
    const asked: string[] = [];
    expect(findFfmpeg(env, file => (asked.push(String(file)), false))).toBeNull();
    expect(asked.every(file => path.isAbsolute(file))).toBe(true);
    expect(findFfmpeg({}, () => true)).toBeNull();
  });
});

describe('watchWithFfmpeg', () => {
  it('finds what shows for a moment, and lets it read this one file and nothing else', async () => {
    const { watching, spawn } = startWith([{ stdout: frames }, { stdout: Buffer.from('jpeg') }]);
    const seen = await watching.watch(wanted);

    expect(seen).toEqual({ sheets: [{ picture: Buffer.from('jpeg').toString('base64'), moments: [220_000, 220_400, 220_500] }], isLabelled: false, everyMs: 50, untilMs: 221_000 });
    for (const [exe, args, options] of spawn.mock.calls) {
      expect(exe).toBe('/bin/ffmpeg');
      expect(args.join(' ')).toContain('-protocol_whitelist file -f mov -ss 220.000 -t');
      expect(options).toMatchObject({ env: { A: 'b' }, owner: { kind: 'setup' } });
    }
    expect(spawn.mock.calls[1]![1].join(' ')).toContain("select='eq(n,0)+eq(n,8)+eq(n,10)'");
  });

  it('shows one moment alone', async () => {
    const { watching, spawn } = startWith([{ stdout: Buffer.from('jpeg') }]);
    expect(await watching.watch({ ...wanted, toMs: null })).toMatchObject({ sheets: [{ moments: [220_000] }] });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('ends one that hangs, and says why one failed', async () => {
    const slow = startWith([{ hangs: true }], { scanMs: 20 });
    await expect(slow.watching.watch(wanted)).rejects.toThrow('no picture');
    expect(slow.kill).toHaveBeenCalled();
    await expect(startWith([{ code: 1, stderr: 'moov atom not found' }]).watching.watch(wanted)).rejects.toThrow('moov atom not found');
  });
});
