import type { NoticeMemory } from './noticeMemory';
import type { Notice } from './notices';

/** What arrives together, such as the end of a goal and a question, is told together. */
export const SETTLE_MS = 1500;
/** At most one notification in this time. What comes meanwhile waits for the next. */
export const GAP_MS = 10_000;
/** Held while the memory is read and written, so that two tabs don't both tell of the same. */
const LOCK = 'minion.notices';

export interface NoticeQueueParts {
  /** The owner is looking at it, so it is not to be told. */
  isSeen: (notice: Notice) => boolean;
  tell: (notices: [Notice, ...Notice[]]) => void;
}

const alone = (run: () => void) => (navigator.locks ? void navigator.locks.request(LOCK, async () => run()) : run());

/** Decides when the owner is told of what: once each, not while they look, and not in a burst. */
export class NoticeQueue {
  private readonly memory: NoticeMemory;
  private readonly parts: NoticeQueueParts;
  private current: readonly Notice[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private toldAt = -Infinity;

  constructor(memory: NoticeMemory, parts: NoticeQueueParts) {
    this.memory = memory;
    this.parts = parts;
  }

  /** `current`: all there is to tell of right now. Call it for every change. */
  update(current: readonly Notice[]) {
    this.current = current;
    // The first look at this computer or browser: the owner has not asked to hear of the past.
    if (this.memory.isEmpty()) return this.memory.claim(current, current);
    const fresh = this.memory.fresh(current);
    const seen = fresh.filter(this.parts.isSeen);
    this.memory.claim(seen, current);
    if (fresh.length > seen.length) this.timer ??= setTimeout(this.flush, Math.max(SETTLE_MS, this.toldAt + GAP_MS - Date.now()));
  }

  /** What is waiting stays untold, and is told by the next `update`. */
  stop() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  // Claimed only now, so that a page that is reloaded meanwhile still tells it.
  private flush = () => {
    this.timer = null;
    alone(() => {
      const fresh = this.memory.fresh(this.current);
      this.memory.claim(fresh, this.current);
      const [first, ...rest] = fresh.filter(notice => !this.parts.isSeen(notice));
      if (!first) return;
      this.toldAt = Date.now();
      this.parts.tell([first, ...rest]);
    });
  };
}
