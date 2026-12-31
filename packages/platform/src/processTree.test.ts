import { describe, expect, it } from 'vitest';
import { findTree, newMarker, startWindow, type ProcessInfo, type TreeRoot } from './processTree.ts';

const T = 1_800_000_000_000;
const rules = { toleranceMs: 100, bootedMs: T - 3_600_000 };
const root: TreeRoot = { ref: { pid: 100, startedAt: startWindow(T, T + 5), marker: 'mine' } };

const proc = (pid: number, ppid: number, startedMs: number, extra: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid,
  ppid,
  startedMs,
  group: null,
  exactStart: String(startedMs),
  memory: 1,
  marker: null,
  ...extra,
});
const pids = (snapshot: ProcessInfo[], from = root) =>
  findTree(snapshot, from, rules)
    .map(({ pid }) => pid)
    .sort((a, b) => a - b);

describe('findTree', () => {
  it('finds the root and every generation below it, in any order', () => {
    expect(pids([proc(400, 300, T + 30), proc(300, 100, T + 20), proc(100, 1, T + 2), proc(7, 1, T + 50)])).toEqual([100, 300, 400]);
  });

  it('leaves a process alone that reused the pid, together with its children', () => {
    expect(pids([proc(100, 1, T + 60_000), proc(300, 100, T + 60_010)])).toEqual([]);
  });

  it('leaves a process alone that has the right pid and time but another marker', () => {
    expect(pids([proc(100, 1, T + 2, { marker: 'other' })])).toEqual([]);
  });

  it('ignores a child that is older than its alleged parent', () => {
    expect(pids([proc(100, 1, T + 2), proc(300, 100, T - 90_000)])).toEqual([100]);
  });

  it('finds descendants by marker when every parent between is gone', () => {
    expect(pids([proc(500, 444, T + 40, { marker: 'mine' }), proc(600, 500, T + 50)])).toEqual([500, 600]);
  });

  it('finds marked orphans even when a stranger has the pid of the root', () => {
    expect(pids([proc(100, 1, T + 60_000), proc(500, 100, T + 40, { marker: 'mine' })])).toEqual([500]);
  });

  it('knows a process by its marker even when the clock was set while it started', () => {
    expect(pids([proc(100, 1, T - 5_000, { marker: 'mine' }), proc(300, 100, T - 4_000)])).toEqual([100, 300]);
  });

  it('leaves the children of another marked process alone that got the pid of the root', () => {
    const seen = { ...root, exitedMs: T + 1_000 };
    expect(pids([proc(100, 1, T + 1_010, { marker: 'other' }), proc(300, 100, T + 1_020, { marker: 'other' })], seen)).toEqual([]);
  });

  it('takes only the root of a sign-in, because the browser it opened belongs to the owner', () => {
    const marker = newMarker({ rootOnly: true });
    const signIn: TreeRoot = { ref: { ...root.ref, marker } };
    const browser = proc(300, 100, T + 20, { marker });
    expect(pids([proc(100, 1, T + 2, { marker }), browser], signIn)).toEqual([100]);
    expect(pids([browser], { ...signIn, exitedMs: T + 1_000 })).toEqual([]);
  });

  it('does not trust the parent pid of an unmarked orphan after a restart', () => {
    expect(pids([proc(300, 100, T + 20)])).toEqual([]);
  });

  it('takes an unmarked orphan when the exit of the root was seen, unless it started later', () => {
    expect(pids([proc(300, 100, T + 20), proc(301, 100, T + 9_000)], { ...root, exitedMs: T + 1_000 })).toEqual([300]);
  });

  it('never matches a process with an unknown start time', () => {
    expect(pids([proc(100, 1, -1), proc(300, 100, -1)])).toEqual([]);
  });

  it('never returns this process', () => {
    expect(pids([proc(100, 1, T + 2), proc(process.pid, 100, T + 20)])).toEqual([100]);
  });

  it('matches nothing for a reference it can not read', () => {
    expect(pids([proc(100, 1, T, { marker: 'mine' })], { ref: { ...root.ref, startedAt: 'nonsense' } })).toEqual([]);
  });

  describe('with process groups', () => {
    it('takes the whole group while the root lives, and what is left of it afterwards', () => {
      const left = proc(300, 1, T + 20, { group: 100 });
      expect(pids([proc(100, 1, T + 2, { group: 100 }), left])).toEqual([100, 300]);
      expect(pids([left])).toEqual([300]);
    });

    it('ignores the group when a stranger leads it, or when the computer restarted since', () => {
      const member = proc(300, 1, T + 60_010, { group: 100 });
      expect(pids([proc(100, 1, T + 60_000, { group: 100 }), member])).toEqual([]);
      expect(findTree([member], root, { ...rules, bootedMs: T + 50_000 })).toEqual([]);
    });
  });
});
