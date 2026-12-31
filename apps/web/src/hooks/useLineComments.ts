import type { Id } from '@orc/contracts';
import { useDraft } from 'hooks/useDraft';
import * as React from 'react';
import { placeKey, type CommentPlace, type LineComment } from 'utils/lineComments';

type Change = { write: LineComment } | { remove: CommentPlace } | 'clear';

const changed = (comments: LineComment[], change: Change): LineComment[] => {
  if (change === 'clear') return [];
  const key = placeKey('write' in change ? change.write : change.remove);
  const at = comments.findIndex(comment => placeKey(comment) === key);
  if ('remove' in change) return comments.filter((_, index) => index !== at);
  return at === -1 ? [...comments, change.write] : comments.with(at, change.write);
};

const isWritten = (comment: LineComment): boolean => comment.text.trim() !== '';

/**
 * What the owner has written about lines of a task's changes and not sent yet. Every keystroke
 * counts, so closing the panel or opening another file loses nothing. Kept in memory only, like
 * every draft. Read on mount: give the caller a `key` per task.
 */
export const useLineComments: (taskId: Id) => {
  /** Also the ones just opened, with nothing in them yet. */
  comments: LineComment[];
  /** The ones with words in them: these are sent. */
  written: LineComment[];
  /** Adds the comment, or replaces the one on the same line. Never changes, like the two below. */
  write: (comment: LineComment) => void;
  remove: (place: CommentPlace) => void;
  clear: () => void;
} = taskId => {
  const { text, setDraft } = useDraft(`line-comments:${taskId}`);
  const [comments, change] = React.useReducer(changed, text, saved => (saved === '' ? [] : (JSON.parse(saved) as LineComment[])));
  const [actions] = React.useState(() => ({
    write: (comment: LineComment) => change({ write: comment }),
    remove: (place: CommentPlace) => change({ remove: place }),
    clear: () => change('clear'),
  }));

  const written = comments.filter(isWritten);
  const draft = written.length === 0 ? '' : JSON.stringify(written);
  React.useEffect(() => {
    if (draft !== text) setDraft(draft);
  });

  return { comments, written, ...actions };
};
