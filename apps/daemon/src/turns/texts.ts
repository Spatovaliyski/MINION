import { TEXT_BATCH_MS, type Id, type Ms, type Store, type Writer } from '@orc/contracts';
import { emitIn } from '../emit.ts';
import { createStreamRedactor, redact, type StreamRedactor } from '../redact.ts';

interface Block {
  redactor: StreamRedactor;
  /** Checked for secrets and not stored yet. */
  ready: string;
}

export interface TurnTexts {
  delta(block: string, text: string): void;
  /** The whole block. Replaces its pieces, so what is still waiting of them is dropped. */
  whole(block: string, text: string): void;
  /** Stores what is waiting now, so that text and what follows it keep their order. */
  flush(): void;
  /** Inside the transaction that ends the turn. Stores the rest of blocks that were cut off. */
  close(w: Writer, at: Ms): void;
  /** Complete blocks, in the order they were finished. */
  readonly done: readonly { block: string; text: string }[];
}

export interface TextStream {
  open(turn: { turnId: Id; session: { id: Id; projectId: Id } }): TurnTexts;
}

/**
 * Collects live text and stores it every TEXT_BATCH_MS. All turns share one transaction,
 * because each commit waits for the disk.
 */
export const createTextStream = (store: Store, clock: () => Ms, onError: (error: unknown) => void, batchMs = TEXT_BATCH_MS): TextStream => {
  const waiting = new Set<(w: Writer, at: Ms) => void>();
  let timer: NodeJS.Timeout | null = null;

  const flushAll = (): void => {
    timer = null;
    if (waiting.size === 0) return;
    const writes = [...waiting];
    waiting.clear();
    try {
      store.tx(w => writes.forEach(write => write(w, clock())));
    } catch (error) {
      onError(error);
    }
  };

  return {
    open: ({ turnId, session }) => {
      const blocks = new Map<string, Block>();
      const done: { block: string; text: string }[] = [];

      const save = (w: Writer, at: Ms, block: string, text: string, final: boolean) =>
        emitIn(w, session, at, 'turn.text', { turnId, block, text, final });
      const write = (w: Writer, at: Ms): void => {
        for (const [name, block] of blocks) {
          if (block.ready === '') continue;
          save(w, at, name, block.ready, false);
          block.ready = '';
        }
      };

      return {
        done,
        delta: (name, text) => {
          if (done.some(finished => finished.block === name)) return;
          let block = blocks.get(name);
          if (!block) blocks.set(name, (block = { redactor: createStreamRedactor(), ready: '' }));
          block.ready += block.redactor.push(text);
          if (block.ready === '') return;
          waiting.add(write);
          timer ??= setTimeout(flushAll, batchMs);
        },
        whole: (name, text) => {
          blocks.delete(name);
          const safe = redact(text);
          done.push({ block: name, text: safe });
          store.tx(w => {
            write(w, clock());
            save(w, clock(), name, safe, true);
          });
          waiting.delete(write);
        },
        flush: () => {
          if (![...blocks.values()].some(block => block.ready !== '')) return;
          store.tx(w => write(w, clock()));
          waiting.delete(write);
        },
        close: (w, at) => {
          for (const block of blocks.values()) block.ready += block.redactor.end();
          write(w, at);
          blocks.clear();
          waiting.delete(write);
        },
      };
    },
  };
};
