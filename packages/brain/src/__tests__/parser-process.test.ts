import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS } from '../limits.ts';
import { createParserHost } from '../parser-host.ts';

const { started } = vi.hoisted(() => ({ started: [] as ChildProcess[] }));
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>();
  const fork = (...args: Parameters<typeof real.fork>) => {
    const child = real.fork(...args);
    started.push(child);
    return child;
  };
  return { ...real, fork };
});

it('survives a parser that dies, reads on with a new one and leaves none behind', async () => {
  const host = createParserHost(DEFAULT_LIMITS);
  const go = (name: string) => host.read('go', `package main\nfunc ${name}() {}\n`);
  const found = (name: string) => ({ symbols: [expect.objectContaining({ name })] });

  expect(await go('First')).toMatchObject(found('First'));
  started[0]!.kill();
  await vi.waitFor(() => expect(host.failure).toContain('The worker ended'));
  expect(await go('Second')).toMatchObject(found('Second'));

  await host.dispose();
  expect(started).toHaveLength(2);
  for (const { exitCode, signalCode } of started) expect(exitCode ?? signalCode).not.toBeNull();
}, 30_000);
