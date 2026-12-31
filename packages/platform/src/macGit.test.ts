import type { CommandResult } from '@orc/contracts';
import { expect, it } from 'vitest';
import { installAppleGit } from './macGit.ts';

const result = (code: number, stderr = ''): CommandResult => ({ code, signal: null, stdout: '', stderr, timedOut: false, truncated: false });

/** `looks`: whether Apple's window is there and whether Git is, each time somebody looks. */
const start = ({ code = 0, looks, signal = new AbortController().signal }: { code?: number; looks: { window: boolean; git: boolean }[]; signal?: AbortSignal }) => {
  const ran: string[] = [];
  let at = 0;
  const now = () => looks[Math.min(at, looks.length - 1)]!;
  const done = installAppleGit({
    exec: async exe => {
      ran.push(exe);
      if (exe.endsWith('xcode-select')) return result(code, 'no');
      const { window } = now();
      at++;
      return result(window ? 0 : 1);
    },
    minimalEnv: () => ({}),
    findProgram: async () => (now().git ? { path: '/usr/bin/git', version: '2.50.1', source: 'system' } : null),
    signal,
    lookEveryMs: 1,
  });
  return { done, ran };
};

it("asks Apple's installer once and waits until Git is there", async () => {
  const open = { window: true, git: false };
  const { done, ran } = start({ looks: [...Array<typeof open>(30).fill(open), { window: false, git: false }, { window: false, git: true }] });
  await done;
  expect(ran.filter(exe => exe.endsWith('xcode-select'))).toHaveLength(1);
});

it('gives up when the window is closed, and when macOS refuses', async () => {
  await expect(start({ looks: [{ window: true, git: false }, { window: false, git: false }] }).done).rejects.toThrow('closed');
  await expect(start({ code: 1, looks: [{ window: false, git: false }] }).done).rejects.toThrow('no');
  // The tools were there already.
  await start({ code: 1, looks: [{ window: false, git: true }] }).done;
});

it('stops waiting when asked to', async () => {
  const stopping = new AbortController();
  const { done } = start({ looks: [{ window: true, git: false }], signal: stopping.signal });
  stopping.abort();
  await expect(done).rejects.toThrow();
});
