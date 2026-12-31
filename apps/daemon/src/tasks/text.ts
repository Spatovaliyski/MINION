/** Marks what others wrote inside a message of the app, line by line, so that none of it reads as the app's own words. */
export const quoted = (text: string): string =>
  text
    .trimEnd()
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map(line => `> ${line}`.trimEnd())
    .join('\n');

/** Cut visibly, never in the middle of a character. */
export const cut = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}… [cut, ${text.length} characters in all]`;

/** The end of a long output is where the error is. */
export const cutStart = (text: string, max: number): string =>
  text.length <= max ? text : `[cut, ${text.length} characters in all] …${text.slice(-max).replace(/^[\uDC00-\uDFFF]/, '')}`;
