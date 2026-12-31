/** Everything that some program or model shows as a new line, so that none of them can fake one. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/**
 * Text that somebody else wrote, for use in a prompt. Every line gets a `>`, and nothing the
 * app writes itself starts with one. A message that contains "The owner wrote:" therefore stays
 * visibly part of that message. No random marker is needed, which keeps prompts reproducible.
 */
export const quote = (text: string): string =>
  text
    .split(LINE_BREAK)
    .map(line => (line === '' ? '>' : `> ${line}`))
    .join('\n');

export const quoteList = (items: readonly string[]): string => items.map(item => quote(`- ${item}`)).join('\n');

/**
 * For names and paths of the owner's project inside a sentence of the app: they can't start a line
 * of their own. That isn't enough for what an agent wrote, which also has to be quoted.
 */
export const oneLine = (text: string): string => text.replace(/[\s\p{Cc}\u2028\u2029]+/gu, ' ').trim();

/** Cut text always says so. Never cuts through a character that takes two code units, such as an emoji. */
export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 6).replace(/[\uD800-\uDBFF]$/, '').trimEnd()} [...]`;
