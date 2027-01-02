import { beforeEach, expect, it, vi } from 'vitest';
import type { DiffPage, ProjectRecord, Sha, TaskRecord } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { createWork } from './work.ts';

const sha = (n: number): Sha => String(n).padStart(40, '0');
const [BASE, HEAD, LATEST] = [sha(1), sha(2), sha(3)];

let now: number;
let trees: number;
let task: TaskRecord;
beforeEach(() => {
  now = 1_000_000;
  trees = 100;
  task = { id: 't', projectId: 'p', kind: 'change', state: 'running', worktree: '/w', machineId: null, headSha: null, baseSha: BASE } as TaskRecord;
});

const snapshot = vi.fn<Git['snapshot']>();
const diff = vi.fn<Git['diff']>();
const mergeBase = vi.fn<Git['mergeBase']>();
const create = () => {
  snapshot.mockReset().mockImplementation(async () => ({ tree: sha(trees++), head: HEAD, mergeHead: null }));
  diff.mockReset().mockImplementation(async (_repo, from, to) => ({ baseSha: from, headSha: to, files: [], patch: '', nextCursor: null }));
  mergeBase.mockReset().mockResolvedValue(BASE);
  const project = { id: 'p', rootPath: '/p', baseBranch: 'main', archivedAt: null } as ProjectRecord;
  const store = { read: { project: () => project, task: () => task } } as unknown as Core['store'];
  const work = createWork({ store, clock: () => now }, { snapshot, diff, mergeBase, head: async () => LATEST });
  const page = (query: { path?: string; cursor?: string } = {}) => work.handlers.taskWork!({ params: { id: 't' }, query } as never, {} as never) as Promise<DiffPage>;
  return { work, page };
};

it('looks once for everybody who asks at the same time or soon after, and again later', async () => {
  const { page, work } = create();
  const pages = await Promise.all([page(), page(), page()]);
  expect(new Set(pages.map(({ headSha }) => headSha)).size).toBe(1);
  now += 1_500;
  expect([(await page()).headSha, (await work.look(task))?.tree]).toEqual([sha(100), sha(100)]);
  expect(snapshot).toHaveBeenCalledTimes(1);
  now += 600;
  expect((await page()).headSha).toBe(sha(101));
  expect(snapshot).toHaveBeenCalledTimes(2);
});

it('tries again at once after a look that failed', async () => {
  const { page } = create();
  snapshot.mockRejectedValueOnce(new Error('broken'));
  await expect(page()).rejects.toThrow('broken');
  expect((await page()).headSha).toBe(sha(100));
});

it('goes on with the version that a cursor belongs to, for the last few of them', async () => {
  const { page } = create();
  const { isCursorOf } = await import('@orc/git');
  const { createHash } = await import('node:crypto');
  const cursorOf = (tree: Sha) => `1.0.${createHash('sha256').update([BASE, tree, ''].join('\0')).digest('hex').slice(0, 12)}`;
  expect(isCursorOf(cursorOf(sha(100)), BASE, sha(100))).toBe(true);
  await page();
  now += 3_000;
  await page();
  const looks = snapshot.mock.calls.length;
  expect((await page({ cursor: cursorOf(sha(100)) })).headSha).toBe(sha(100));
  expect(snapshot).toHaveBeenCalledTimes(looks);
  for (let i = 0; i < 5; i++) {
    now += 3_000;
    await page();
  }
  // Too old. Git then says that the cursor is of another version.
  expect((await page({ cursor: cursorOf(sha(100)) })).headSha).toBe(sha(106));
});

it('shows no key that is in the work, because a phone can ask for it too', async () => {
  const { page } = create();
  const key = `ghp_${'a1B2'.repeat(9)}`;
  diff.mockImplementation(async (_repo, from, to) => ({ baseSha: from, headSha: to, files: [], patch: `+const token = '${key}';\n`, nextCursor: null }));
  const { patch } = await page();
  expect(patch).toContain('[redacted]');
  expect(patch).not.toContain(key);
});

it('leaves out what comes in from the base branch while conflicts are resolved', async () => {
  const { page } = create();
  snapshot.mockResolvedValue({ tree: sha(100), head: HEAD, mergeHead: LATEST });
  mergeBase.mockImplementation(async (_repo, a, b) => (a === b ? a : BASE));
  expect((await page()).baseSha).toBe(LATEST);
});

it('has nothing to show of a report, without a folder, with a folder that is gone or on another computer', async () => {
  const { page, work } = create();
  for (const change of [{ kind: 'report' }, { worktree: null }, { machineId: 'mac' }] as Partial<TaskRecord>[]) {
    const before = task;
    task = { ...task, ...change };
    await expect(page()).rejects.toMatchObject({ code: 'not_found' });
    expect(await work.look(task)).toBeNull();
    task = before;
  }
  expect(snapshot).not.toHaveBeenCalled();
  snapshot.mockResolvedValue(null);
  await expect(page()).rejects.toMatchObject({ code: 'not_found' });
});
