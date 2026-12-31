import type { Id, QuestionView } from '@orc/contracts';
import * as React from 'react';

const AWAY_KEY = 'minion.questions-put-away';
const NONE: ReadonlySet<Id> = new Set();

const readAway = (): ReadonlySet<Id> => {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(AWAY_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : []);
  } catch {
    return NONE;
  }
};

/**
 * Which of the open questions is in view above the message box, and whether the owner has put them
 * away. That is only a matter of this tab: the questions stay open. A new one brings the card back.
 */
export function useQuestionDock(questions: readonly QuestionView[]) {
  const [shown, setShown] = React.useState<{ id: Id | null; index: number }>({ id: null, index: 0 });
  const [away, setAway] = React.useState(readAway);
  /** Counts how often a question was asked for from elsewhere on the page. */
  const [asked, setAsked] = React.useState(0);

  const fresh = questions.find(({ id }) => !away.has(id));
  const isAway = questions.length > 0 && fresh === undefined;
  // What arrives while the others are put away is the one to show. Adjusted during render, so that no other flashes up.
  const isNew = fresh !== undefined && questions.some(({ id }) => away.has(id));
  const found = questions.findIndex(({ id }) => id === (isNew ? fresh.id : shown.id));
  // The next one takes the place of one that was answered.
  const index = found >= 0 ? found : Math.max(0, Math.min(shown.index, questions.length - 1));
  const current = questions[index] ?? null;
  if (isNew) setAway(NONE);
  // By its id, so that an answer from another device never puts another question under the finger.
  if (current && (current.id !== shown.id || index !== shown.index)) setShown({ id: current.id, index });

  React.useEffect(() => {
    try {
      window.sessionStorage.setItem(AWAY_KEY, JSON.stringify([...away]));
    } catch {
      // Private-mode browsers reject writes; the choice still holds while the page is open.
    }
  }, [away]);

  const show = (id: Id) => {
    setAway(NONE);
    setShown({ id, index: questions.findIndex(question => question.id === id) });
  };

  return {
    current,
    index,
    isAway,
    putAway: () => setAway(new Set(questions.map(({ id }) => id))),
    /** Also brings them back. */
    show,
    /** From its line in the conversation: the card also takes the focus, which shows where it is. */
    pointTo: (id: Id) => {
      show(id);
      setAsked(count => count + 1);
    },
    asked,
    /** Round and round. */
    step: (by: 1 | -1) => show(questions[(index + by + questions.length) % questions.length]!.id),
  };
}
