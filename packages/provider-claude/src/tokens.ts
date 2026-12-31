import type { TokenUse } from '@orc/contracts';

type Reported = Partial<Record<'input_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens' | 'output_tokens', unknown>> | null | undefined;

export const count = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0);

/** Anthropic's input tokens are those outside the cache, as in the contract. */
const read = (usage: Reported): TokenUse => ({
  inputTokens: count(usage?.input_tokens),
  cachedTokens: count(usage?.cache_read_input_tokens),
  cacheWriteTokens: count(usage?.cache_creation_input_tokens),
  outputTokens: count(usage?.output_tokens),
});

const combine = (a: TokenUse, b: TokenUse, one: (a: number, b: number) => number): TokenUse => ({
  inputTokens: one(a.inputTokens, b.inputTokens),
  cachedTokens: one(a.cachedTokens, b.cachedTokens),
  cacheWriteTokens: one(a.cacheWriteTokens, b.cacheWriteTokens),
  outputTokens: one(a.outputTokens, b.outputTokens),
});

const NOTHING = read(null);
const add = (a: TokenUse, b: TokenUse): TokenUse => combine(a, b, (x, y) => x + y);
const isNothing = (use: TokenUse): boolean => Object.values(use).every(value => value === 0);

/**
 * The tokens of one turn. `usage` of a result is of its own turn only. Not `modelUsage`: that goes on
 * from the earlier turns of a resumed session, and only when its transcript has them. So the calls that
 * Claude Code makes on the side, such as summing up a full context, are in the cost but not in here.
 */
export class TurnTokens {
  #settled = NOTHING;
  /** Requests since the last result, by message. A turn that is stopped or crashes has no result. */
  readonly #requests = new Map<string, TokenUse>();
  /** The size of the conversation: all that the last request read and answered. Null: summed up, to an unknown size. */
  context: number | null | undefined;

  /** One request says it several times, and its later numbers include the earlier ones. */
  request(messageId: string, usage: Reported): void {
    const known = combine(this.#requests.get(messageId) ?? NOTHING, read(usage), Math.max);
    this.#requests.set(messageId, known);
    const size = known.inputTokens + known.cachedTokens + known.cacheWriteTokens + known.outputTokens;
    // Messages that Claude Code writes itself name no tokens.
    if (size > 0) this.context = size;
  }

  result(usage: Reported): void {
    const said = read(usage);
    // After some failures the result holds only zeros, whatever the requests have used.
    this.#settled = isNothing(said) ? this.#sum() : add(this.#settled, said);
    this.#requests.clear();
  }

  /** Undefined while nobody has named a number. */
  total(): TokenUse | undefined {
    const sum = this.#sum();
    return isNothing(sum) ? undefined : sum;
  }

  #sum(): TokenUse {
    return [...this.#requests.values()].reduce(add, this.#settled);
  }
}
