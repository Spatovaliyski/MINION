import { randomUUID } from 'node:crypto';
import { APP_SLUG, type ProcRef } from '@orc/contracts';

/** Every process we start carries its marker in this variable, and its descendants inherit it. */
export const MARKER_VARIABLE = `${APP_SLUG.toUpperCase()}_PROCESS`;

/** Part of the marker, because after a restart nothing else says what a process was started for. */
const ROOT_ONLY = 'alone-';

/** `rootOnly` for a program whose descendants are not ours to end. */
export const newMarker = ({ rootOnly = false }: { rootOnly?: boolean } = {}): string => `${rootOnly ? ROOT_ONLY : ''}${randomUUID()}`;

export const isRootOnly = ({ marker }: ProcRef): boolean => marker.startsWith(ROOT_ONLY);

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** The process group on macOS. Null on Windows, which has none. */
  group: number | null;
  /** Far in the past when the system won't tell, so that it never counts as started after something. */
  startedMs: number;
  /** The start time exactly as the system gave it, for the last check before a kill. */
  exactStart: string;
  memory: number;
  /** The value of MARKER_VARIABLE in its environment, if that could be read. */
  marker: string | null;
}

export interface TreeRoot {
  ref: ProcRef;
  /** When this daemon saw the root exit. Unknown after a restart. */
  exitedMs?: number;
}

/** Between two clock readings around the start. Asking the system for the exact time would cost a snapshot per start. */
export const startWindow = (beforeMs: number, afterMs: number): string => `${beforeMs}-${afterMs}`;

const parseWindow = (startedAt: string): { from: number; to: number } | null => {
  const match = /^(\d+)-(\d+)$/.exec(startedAt);
  return match ? { from: Number(match[1]), to: Number(match[2]) } : null;
};

/**
 * The processes in one snapshot that belong to `root`: itself, its descendants, and descendants whose
 * parents are gone. Doubt always means "not ours", because the caller kills the result.
 *
 * Parent pids alone prove little: Windows never updates them, and the pid of a parent that ended may
 * belong to a stranger by now. So a link counts only when the child started after that parent, and
 * orphans need their inherited marker, their process group, or an exit time that we saw ourselves.
 *
 * The marker is random and only inherited, so it is proof without a matching time. Times can be off:
 * for up to a minute after the clock was set, Node's own clock still shows the old time.
 */
export const findTree = (
  snapshot: ProcessInfo[],
  { ref, exitedMs }: TreeRoot,
  { toleranceMs, bootedMs }: { toleranceMs: number; bootedMs: number },
): ProcessInfo[] => {
  const window = parseWindow(ref.startedAt);
  if (!window) return [];
  const from = window.from - toleranceMs;
  const holder = snapshot.find(({ pid }) => pid === ref.pid);
  const rootLives =
    holder !== undefined &&
    (holder.marker === null ? holder.startedMs >= from && holder.startedMs <= window.to + toleranceMs : holder.marker === ref.marker);
  if (isRootOnly(ref)) return rootLives ? [holder] : [];

  // A pid is not given out while a group with that number exists, so any other holder means our group is gone.
  const groupIsOurs = rootLives || (holder === undefined && window.from > bootedMs);

  const belongs = (candidate: ProcessInfo) => {
    if (candidate.pid === ref.pid) return rootLives;
    if (candidate.marker !== null) return candidate.marker === ref.marker;
    if (candidate.startedMs < from) return false;
    if (candidate.group === ref.pid && groupIsOurs) return true;
    return candidate.ppid === ref.pid && !rootLives && exitedMs !== undefined && candidate.startedMs <= exitedMs + toleranceMs;
  };

  const found = new Map(snapshot.filter(belongs).map(info => [info.pid, info]));
  for (const parent of found.values()) {
    for (const child of snapshot) {
      if (child.ppid === parent.pid && child.startedMs >= parent.startedMs) found.set(child.pid, found.get(child.pid) ?? child);
    }
  }
  // Can't happen by descent, but a mistake here would end the daemon.
  found.delete(process.pid);
  return [...found.values()];
};
