import type { Sha } from '@orc/contracts';
import type { PatchPlace } from 'utils/patch';
import { shortSha } from 'utils/shortSha';

/** What the owner says about one line of the changes at one commit. */
export interface LineComment extends PatchPlace {
  sha: Sha;
  /** The line as it was shown, with its + or -. */
  code: string;
  text: string;
}
export type CommentPlace = Pick<LineComment, 'sha' | keyof PatchPlace>;

/** The agent only needs to recognise the line. Generated code can have lines of a whole file. */
const QUOTE_MAX = 200;

export const placeKey = ({ sha, path, side, line }: CommentPlace): string => [sha, side, line, path].join(':');

const quote = (code: string): string => {
  const characters = [...code];
  return characters.length > QUOTE_MAX ? `${characters.slice(0, QUOTE_MAX).join('')}…` : code;
};

/**
 * One message for the agent out of what the owner says in general and about single lines. The
 * commit is named, because line numbers mean nothing once the file has changed. English like
 * everything else that agents read.
 */
export const feedbackMessage = (general: string, comments: readonly LineComment[]): string => {
  const shas = [...new Set(comments.map(comment => comment.sha))];
  const parts = shas.map(sha => {
    const list = comments
      .filter(comment => comment.sha === sha)
      .sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1))
      .map(({ path, side, line, code, text }) => `${path}, ${side === 'old' ? `removed line ${line} of the old file` : `line ${line}`}:\n> ${quote(code)}\n${text.trim()}`);
    return [`Comments on lines of commit ${shortSha(sha)}:`, ...list].join('\n\n');
  });
  return [general.trim(), ...parts].filter(Boolean).join('\n\n');
};
