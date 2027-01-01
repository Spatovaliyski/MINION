import { afterEach, beforeEach, expect, it } from 'vitest';
import { createRunner, type Runner } from '../runner.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let runner: Runner;
beforeEach(() => {
  f = createFixture();
  runner = createRunner({ platform: f.platform, identity: { name: 'x', email: 'x' } });
});
afterEach(() => f.clean());

it('passes bytes through as they are, and says what Git said', async () => {
  const data = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 256));
  const parts: Buffer[] = [];
  const input = (async function* () {
    yield data.subarray(0, 5);
    yield data.subarray(5);
  })();
  let id = '';
  await runner.pipe(f.repo, ['hash-object', '-w', '--stdin'], { input, onOutput: chunk => void (id += Buffer.from(chunk).toString()) });
  await runner.pipe(f.repo, ['cat-file', 'blob', id.trim()], { onOutput: chunk => void parts.push(Buffer.from(chunk)) });
  expect(Buffer.concat(parts).equals(data)).toBe(true);
  await expect(runner.pipe(f.repo, ['cat-file', 'blob', 'nothing'])).rejects.toMatchObject({ code: 'internal', message: expect.stringContaining('nothing') });
  expect(await runner.pipe(f.repo, ['cat-file', 'blob', 'nothing'], { allow: 'any' })).toMatchObject({ code: 128 });
});

it('ends Git at each limit, and when its output is refused', async () => {
  const endless = (async function* () {
    yield `${f.base}\n`;
    await new Promise(() => {});
  })();
  const pipe = (options: Parameters<Runner['pipe']>[2]) => runner.pipe(f.repo, ['cat-file', '--batch'], { input: endless, ...options });
  await expect(pipe({ timeoutMs: 300 })).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('too long') });
  await expect(pipe({ input: `${f.base}\n`, maxBytes: 10 })).rejects.toMatchObject({ details: { reason: 'too_large' } });
  await expect(pipe({ input: `${f.base}\n`, onOutput: () => { throw new Error('refused'); } })).rejects.toThrow('refused');
  await expect(pipe({ signal: AbortSignal.timeout(300) })).rejects.toMatchObject({ name: 'TimeoutError' });
});

it('never gets what signs the owner in, and is recorded', async () => {
  const { spawn, minimalEnv } = f.platform;
  const asked: unknown[] = [];
  f.platform.minimalEnv = (extra, options) => (asked.push(options?.signIn), minimalEnv(extra, options));
  f.platform.spawn = (exe, args, options) => (asked.push(options.owner?.kind, options.env.GIT_ALLOW_PROTOCOL), spawn(exe, args, options));
  await runner.pipe(f.repo, ['version']);
  expect(asked).toEqual([false, 'setup', 'none']);
});
