/** Hands items from callbacks to one reader. Items that are already in it are still read after `close`. */
export class Inbox<T> {
  #items: T[] = [];
  #closed = false;
  #wake: (() => void) | null = null;

  push(item: T): void {
    if (this.#closed) return;
    this.#items.push(item);
    this.#wake?.();
  }

  close(): void {
    this.#closed = true;
    this.#wake?.();
  }

  /** Undefined once it is closed and empty. */
  async next(): Promise<T | undefined> {
    while (this.#items.length === 0 && !this.#closed) {
      await new Promise<void>(resolve => (this.#wake = resolve));
    }
    return this.#items.shift();
  }
}
