import { useStoredFlag } from './useStoredFlag';

// Namespaced so they can't collide with another app on the same origin. The chat's keeps the name
// from when there was one choice for all pages.
const KEYS = { chat: 'minion.rail-collapsed', pages: 'minion.rail-collapsed.pages' };

/**
 * Whether the workstation column is folded away on a wide screen. It starts open beside a chat and
 * closed beside every other page, and what the owner chose is remembered for each of the two.
 */
export function useRailCollapsed(isChat: boolean) {
  const [collapsed, setCollapsed] = useStoredFlag(isChat ? KEYS.chat : KEYS.pages, !isChat);
  return { collapsed, toggle: () => setCollapsed(!collapsed) };
}
