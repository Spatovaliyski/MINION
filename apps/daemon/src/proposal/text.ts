/**
 * Text without anything that can't be seen: characters without a width, marks that turn the
 * direction of reading, and tags. Many blank lines or spaces go too, because they push what follows
 * out of view. With either, text could tell an agent something that the owner doesn't see.
 */
export const visible = (text: string): string =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[^\n\t\P{C}]|[\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, '')
    .replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n')
    // Indented lines of code keep their shape.
    .replace(/[^\S\n]{13,}/g, ' ')
    .trim();
