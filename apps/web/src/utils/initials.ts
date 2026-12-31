/**
 * Two letters that stand for a name where only an icon fits: of its first two words, or the first
 * two of a single word. A capital inside a word starts another one, as in "ShopApp".
 */
export const initialsOf = (name: string): string => {
  const words = name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').match(/[\p{L}\p{N}]+/gu) ?? [];
  const [first = '', second] = words;
  // Array.from, because a letter can be more than one unit of a string.
  const letters = second ? [Array.from(first)[0], Array.from(second)[0]] : Array.from(first).slice(0, 2);
  return letters.join('').toUpperCase();
};
