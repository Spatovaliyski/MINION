type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

/**
 * <Who reads, who writes, and why a reload isn't acceptable.> Lets the reader
 * resync after the write without a global store.
 */
export const publish__Name__Changed = (scopeId: string) => {
  listeners.get(scopeId)?.forEach(listener => listener());
};

/** Returns its own unsubscribe, so it drops straight into `useEffect`. */
export const subscribeTo__Name__ = (scopeId: string, listener: Listener) => {
  const forScope = listeners.get(scopeId) ?? new Set<Listener>();
  forScope.add(listener);
  listeners.set(scopeId, forScope);

  return () => {
    forScope.delete(listener);
    if (forScope.size === 0) {
      listeners.delete(scopeId);
    }
  };
};
