import type { Id } from '@orc/contracts';
import type { GraphPositions } from '@orc/graph-view';

const STORAGE_KEY = 'minion.brain-positions';
/** The projects looked at last. An older one is laid out again, which takes a second or two. */
export const MAX_PROJECTS = 8;
/** Nodes beyond this find a place around the saved ones. */
export const MAX_NODES = 2000;

/** Most recent first. */
type Saved = { projectId: Id; nodes: [id: string, x: number, y: number][] }[];

const read = (): Saved => {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter(entry => typeof entry?.projectId === 'string' && Array.isArray(entry.nodes) && entry.nodes.every(Array.isArray)) : [];
  } catch {
    return [];
  }
};

/** Where the nodes of a project lay last time on this device, or null. The renderer checks each place. */
export const loadPositions = (projectId: Id): GraphPositions | null => {
  const saved = read().find(entry => entry.projectId === projectId);
  return saved ? { version: 1, nodes: Object.fromEntries(saved.nodes.map(([id, x, y]) => [id, [x, y] as const])) } : null;
};

/** Keeps the map of a project as it is for the next visit. Only a convenience, so failing is fine. */
export const savePositions = (projectId: Id, positions: GraphPositions) => {
  const nodes = Object.entries(positions.nodes)
    .slice(0, MAX_NODES)
    .map(([id, [x, y]]): Saved[number]['nodes'][number] => [id, Math.round(x), Math.round(y)]);
  const all = [{ projectId, nodes }, ...read().filter(entry => entry.projectId !== projectId)];
  // When the browser's storage is full, the maps not seen for the longest go first.
  for (let kept = Math.min(all.length, MAX_PROJECTS); kept > 0; kept--) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all.slice(0, kept)));
      return;
    } catch {
      // Full, or refused altogether in a private window: then the last round fails as well.
    }
  }
};
