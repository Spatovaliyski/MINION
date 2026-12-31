import type { DoneEvent, TokenUse } from '@orc/contracts';
import { number, record, text, type Json } from './protocol.ts';

type Count = Record<'input' | 'cached' | 'written' | 'output', number>;

/** The notification that `TurnTokens` reads. */
export const TOKENS_USED = 'thread/tokenUsage/updated';

/** `cacheWriteInputTokens` can be missing: other versions of Codex may not count them. */
const readCount = (count: unknown): Count | null => {
  const { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens } = record(count);
  const [input, output] = [number(inputTokens), number(outputTokens)];
  return input === null || output === null ? null : { input, cached: number(cachedInputTokens) ?? 0, written: number(cacheWriteInputTokens) ?? 0, output };
};

const NOTHING: Count = { input: 0, cached: 0, written: 0, output: 0 };

const isSame = (a: Count, b: Count | null): boolean => b !== null && a.input === b.input && a.cached === b.cached && a.written === b.written && a.output === b.output;

/**
 * The tokens of one turn. Codex counts the whole thread, over all its turns and also after a restart.
 * Its other number, of the last request alone, can't be added up: Codex repeats it, for example with
 * each new reading of the limits. So the turn is the total at its end without the one before it.
 */
export class TurnTokens {
  /** By turn. For a resumed thread Codex first repeats the total of the turn before. */
  readonly #totals = new Map<string, Count>();
  readonly #isNewThread: boolean;
  /** A resumed thread that had counted nothing yet, because its first request was refused or stopped. */
  #firstCounted: string | null = null;
  #context: DoneEvent['context'];

  constructor(isNewThread: boolean) {
    this.#isNewThread = isNewThread;
  }

  /** The size of the conversation as last reported: the last request with its answer, never the total of the thread. */
  get context(): DoneEvent['context'] {
    return this.#context;
  }

  read(params: Json): void {
    const { last, modelContextWindow } = record(params.tokenUsage);
    const { totalTokens, inputTokens, outputTokens } = record(last);
    const size = number(totalTokens) ?? (number(inputTokens) ?? 0) + (number(outputTokens) ?? 0);
    const window = number(modelContextWindow);
    // For a resumed thread this first repeats the one before the turn, which is right until a request follows.
    if (size > 0) this.#context = { used: size, window: window !== null && window > 0 ? window : null };
    const turnId = text(params.turnId);
    const total = readCount(record(params.tokenUsage).total);
    if (turnId === null || total === null) return;
    if (this.#totals.size === 0 && isSame(total, readCount(record(params.tokenUsage).last))) this.#firstCounted = turnId;
    // Once the context is full, Codex replaces its count by the size of the context.
    if (total.input >= (this.#totals.get(turnId)?.input ?? 0)) this.#totals.set(turnId, total);
  }

  /** Undefined when Codex didn't say it, or not what was before the turn. */
  of(turnId: string | null): TokenUse | undefined {
    const end = this.#totals.get(turnId ?? '');
    const start = [...this.#totals].findLast(([id]) => id !== turnId)?.[1] ?? (this.#isNewThread || this.#firstCounted === turnId ? NOTHING : undefined);
    if (!end || !start) return undefined;
    const [input, cached, written, output] = [end.input - start.input, end.cached - start.cached, end.written - start.written, end.output - start.output];
    if (Math.min(input, cached, written, output) < 0) return undefined;
    // OpenAI's input tokens include those of the cache.
    return { inputTokens: Math.max(0, input - cached - written), cachedTokens: cached, cacheWriteTokens: written, outputTokens: output };
  }
}
