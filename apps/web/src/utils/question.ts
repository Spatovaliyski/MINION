import type { QuestionView } from '@orc/contracts';

/** Longer than this it is no question to take in at a glance, so none of it stands out. */
const MAX_QUESTION = 300;
/** Longer labels, or more of them, are easier to compare one below the other. */
const MAX_SHORT_LABEL = 28;
const MAX_SHORT_OPTIONS = 3;

export interface QuestionParts {
  /** What is asked. */
  question: string;
  /** What stands after it, empty when there is nothing. */
  background: string;
  /** False when it can't be told apart: then `question` is the whole text, for one plain look. */
  isClear: boolean;
}

/**
 * Finds the question in a text that may go on with its background, as those from before that had a
 * place of its own do. Only up to its last question mark, so that no part of a question is ever muted.
 */
export const splitQuestion = (body: string): QuestionParts => {
  const text = body.trim();
  const end = text.search(/\?(?=\s[^?]*$|$)/) + 1;
  const question = end > 0 ? text.slice(0, end) : text;
  const isClear = question.length <= MAX_QUESTION && !/\n\s*\n/.test(question) && (end > 0 || !text.includes('?'));
  return isClear ? { question, background: text.slice(question.length).trim(), isClear } : { question: text, background: '', isClear };
};

/** A few short options fit side by side as buttons. All others are a list. */
export const hasShortOptions = ({ options, multiple }: Pick<QuestionView, 'options' | 'multiple'>): boolean =>
  !multiple && options.length <= MAX_SHORT_OPTIONS && options.every(({ label, explanation }) => explanation === undefined && label.length <= MAX_SHORT_LABEL);
