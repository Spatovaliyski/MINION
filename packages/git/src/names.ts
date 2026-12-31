import { APP_SLUG, type Id } from '@orc/contracts';

const MAX_WORDS = 40;
/** What Git and most programs show without cutting. */
const MAX_SUBJECT = 72;

/** Never leaves half of a character that takes two code units. */
const cutAt = (text: string, max: number): string => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

/**
 * The branch for a task's work. The id makes it unique, the words are only for people. Letters
 * and digits of any script stay; everything else could mean something to Git, a shell or a file
 * system, or not be seen at all. Store the result: a later title gives another name.
 */
export const taskBranch = (taskId: Id, title: string): string => {
  const words = title.replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  let name = cutAt(words[0] ?? '', MAX_WORDS);
  for (const word of words.slice(1)) {
    if (name.length + 1 + word.length > MAX_WORDS) break;
    name += `-${word}`;
  }
  return `${APP_SLUG}/${taskId}${name === '' ? '' : `-${name}`}`;
};

/**
 * The first line of a commit for a task. An agent chooses the title, so it must not be able to
 * add lines that Git reads as "Co-authored-by", or characters that hide or reorder what is shown.
 */
export const commitSubject = (taskId: Id, title: string): string => {
  const line = title
    .replace(/[\s\p{Cc}]+/gu, ' ')
    // Two of the invisible ones belong to the spelling of some languages and to emoji.
    .replace(/(?![\u200C\u200D])[\p{Cf}\p{Cs}]/gu, '')
    .trim();
  if (!/[^\s\p{Default_Ignorable_Code_Point}]/u.test(line)) return `Task ${taskId}`;
  return line.length <= MAX_SUBJECT ? line : `${cutAt(line, MAX_SUBJECT - 1).trimEnd()}…`;
};
