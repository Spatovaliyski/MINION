const DESKTOP_WIDTH = 1440;

let width = DESKTOP_WIDTH;
const listeners = new Set<() => void>();

const matches = (query: string) => {
  const min = /min-width:\s*([\d.]+)px/.exec(query);
  if (min) return width >= Number(min[1]);
  return false;
};

/** Makes `matchMedia` answer as a window of this width, and tells subscribers. */
export const setViewport = (next: number) => {
  width = next;
  window.innerWidth = next;
  listeners.forEach(listener => listener());
  window.dispatchEvent(new Event('resize'));
};

export const resetViewport = () => {
  listeners.clear();
  width = DESKTOP_WIDTH;
  window.innerWidth = DESKTOP_WIDTH;
  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return matches(query);
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }) as unknown as MediaQueryList;
};
