/** Cards and branches have little room for a title, and the task has the whole text anyway. */
const TITLE_LENGTH = 80;

/** A title for a task from what it should do: the first line, cut after a word. Empty only for an empty text. */
export const titleFrom = (brief: string): string => {
  const [first = ''] = brief.trim().split('\n', 1);
  // A heading or a list looks right in the task, but not as a title.
  const line = first.trim().replace(/^(?:#+|[-*])\s+/, '');
  const letters = [...line];
  if (letters.length <= TITLE_LENGTH) return line;
  const start = letters.slice(0, TITLE_LENGTH - 1).join('');
  const end = start.lastIndexOf(' ');
  return `${end > 0 ? start.slice(0, end) : start}…`;
};
