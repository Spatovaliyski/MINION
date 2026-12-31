import type { Notice } from './notices';

// Namespaced so it can't collide with another app on the same origin.
const STORAGE_KEY = 'minion.notified';
/** How many keys of what is over are remembered. The oldest are forgotten first. */
const KEPT = 500;

interface Told {
  /** Keys that never come again. */
  once: string[];
  /** Keys that can, while what they stand for is still there. */
  open: string[];
}

const NOTHING: Told = { once: [], open: [] };
const isKeys = (value: unknown): value is string[] => Array.isArray(value) && value.every(key => typeof key === 'string');

/**
 * What the owner has been told of, so that a reload, a restart or a reconnect tells nothing again. Read
 * anew each time, because every tab of this browser shares it. Where storage fails, it lasts as long as the page.
 */
export class NoticeMemory {
  private held: Told | null = null;
  private broken = false;

  private read(): Told | null {
    if (this.broken) return this.held;
    try {
      const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Told> | null;
      return value && isKeys(value.once) && isKeys(value.open) ? { once: value.once, open: value.open } : null;
    } catch {
      return this.held;
    }
  }

  /** True before the first `claim`: then nothing that is there counts as news. */
  isEmpty(): boolean {
    return this.read() === null;
  }

  /** Those nobody has been told of. */
  fresh(notices: readonly Notice[]): Notice[] {
    const { once, open } = this.read() ?? NOTHING;
    const [known, still] = [new Set(once), new Set(open)];
    return notices.filter(({ key, recurs }) => !(recurs ? still : known).has(key));
  }

  /**
   * Notes `taken` as told. `current` is all there is: a recurring one that left it can be told again, and one
   * that is still in it is never forgotten, however old.
   */
  claim(taken: readonly Notice[], current: readonly Notice[]) {
    const { once, open } = this.read() ?? NOTHING;
    const recurring = new Set(current.filter(({ recurs }) => recurs).map(({ key }) => key));
    const there = new Set(current.map(({ key }) => key));
    const told = [...new Set([...once, ...taken.filter(({ recurs }) => !recurs).map(({ key }) => key)])];
    const over = told.filter(key => !there.has(key));
    const forgotten = new Set(over.slice(0, Math.max(0, over.length - KEPT)));
    const next: Told = {
      once: told.filter(key => !forgotten.has(key)),
      open: [...new Set([...open.filter(key => recurring.has(key)), ...taken.filter(({ recurs }) => recurs).map(({ key }) => key)])],
    };
    this.held = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      this.broken = true;
    }
  }
}
