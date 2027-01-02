import type { Id, QuestionView } from '@orc/contracts';
import { useDecisions } from 'hooks/useDecisions';
import { useDraftStore } from 'hooks/useDraft';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { DecisionsService } from 'services/Decisions';

const draftOf = (id: Id) => `answer/${id}`;

/**
 * The answers to several open questions, kept until the owner sends all of them together: whoever asked then
 * reads them in one turn instead of one for each. Beside the unsent messages, so they survive a look at another page.
 */
export function useAnswers(projectId: Id, questions: readonly QuestionView[]) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, answerAll } = useDecisions();
  const drafts = useDraftStore();
  const stored = React.useSyncExternalStore(drafts.subscribe, () => JSON.stringify(questions.map(({ id }) => drafts.text(draftOf(id)))));
  const texts = JSON.parse(stored) as string[];
  const given = new Map(questions.flatMap(({ id }, index) => (texts[index] ? [[id, JSON.parse(texts[index]) as DecisionsService.Answer] as const] : [])));

  return {
    busy,
    given,
    /** With a single question there is nothing to collect, so its answer goes out at once. */
    isBundle: questions.length > 1 || given.size > 0,
    /** Null takes it back. */
    keep: (id: Id, answer: DecisionsService.Answer | null) => drafts.setText(draftOf(id), answer ? JSON.stringify(answer) : ''),
    /** Those that have an answer so far. Resolves false when that failed. */
    send: async (): Promise<boolean> => {
      const answered = await answerAll(projectId, [...given].map(([questionId, answer]) => ({ questionId, given: answer })));
      if (answered === null) return false;
      for (const id of given.keys()) {
        drafts.setText(draftOf(id), '');
        drafts.setText(`question/${id}`, '');
      }
      if (answered.length < given.size) addToast({ kind: 'info', message: t('needs.some_answered_elsewhere', { count: given.size - answered.length }) });
      return true;
    },
  };
}
