import { taskIdOf, type QuestionView, type Role, type TaskView } from '@orc/contracts';
import { QuestionCard } from 'components/QuestionCard';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { ChevronLeft, ChevronRight, MessageCircleQuestionMark, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import { titleOf } from 'utils/roleChats';
import type { useQuestionDock } from '../../hooks/useQuestionDock';
import cssClasses from './QuestionDock.scss';

/** Where the focus goes when what had it goes away. */
const CARD = '[data-shown] [role="group"]';
const SHOW = '[data-show]';
const stepTo = (by: 1 | -1) => `[data-shown] [data-step="${by}"]`;

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** The open questions for the owner, one at a time, above the message box wherever the conversation is scrolled to. */
export function QuestionDock({ questions, dock, roles, tasks, handle, onEmpty }: QuestionDock.Props) {
  const { t } = useTranslation();
  const { current, index, isAway, asked, putAway, show, step } = dock;
  const root = React.useRef<HTMLDivElement>(null);
  /** Set while something done in here is about to take away what has the focus. */
  const nextFocus = React.useRef<{ to: string; isSent: boolean } | null>(null);
  const currentId = current?.id ?? null;

  React.useEffect(() => {
    if (nextFocus.current === null) return;
    const { to, isSent } = nextFocus.current;
    const next = root.current?.querySelector<HTMLElement>(to) ?? null;
    nextFocus.current = null;
    if (!next) onEmpty();
    // An answer takes a moment, in which the owner may have gone on with something else.
    else if (isSent) focusIfLost(next);
    else next.focus();
    // Only when another card takes the place, not when the page passes another function.
  }, [currentId, isAway]);

  React.useEffect(() => {
    if (asked > 0) root.current?.querySelector<HTMLElement>(CARD)?.focus();
  }, [asked]);

  const move = (focus: string, action: () => void) => {
    nextFocus.current = { to: focus, isSent: false };
    action();
  };

  const askerOf = ({ askedBy }: QuestionView): string | undefined => {
    const task = tasks.find(({ id }) => id === taskIdOf(askedBy));
    return task && t('needs.asked_by', { role: titleOf(roles, task.role), task: task.title });
  };

  return (
    <div ref={root}>
      {current && isAway && (
        <Button kind="ghost" size="sm" className={cssClasses.away} data-show icon={<MessageCircleQuestionMark {...ICON} />} onClick={() => move(CARD, () => show(current.id))}>
          <span className={cssClasses.count}>{t('needs.open_questions', { count: questions.length })}</span>
          {t('needs.show')}
        </Button>
      )}
      {/* All of them stay mounted, so that what is ticked in one is still there after a look at another. */}
      {questions.map(question => {
        const isShown = !isAway && question.id === currentId;
        return (
          <div key={question.id} hidden={!isShown} data-shown={isShown || undefined}>
            <QuestionCard
              question={question}
              className={cssClasses.card}
              asker={askerOf(question)}
              handle={isShown ? handle : undefined}
              onSending={() => {
                nextFocus.current = { to: CARD, isSent: true };
              }}
              tools={
                <>
                  {questions.length > 1 && (
                    <>
                      <IconButton label={t('needs.previous_question')} icon={<ChevronLeft {...ICON} />} data-step="-1" onClick={() => move(stepTo(-1), () => step(-1))} />
                      <span className={cssClasses.place}>{t('needs.question_place', { place: index + 1, all: questions.length })}</span>
                      <IconButton label={t('needs.next_question')} icon={<ChevronRight {...ICON} />} data-step="1" onClick={() => move(stepTo(1), () => step(1))} />
                    </>
                  )}
                  <IconButton label={t('needs.put_away')} icon={<X {...ICON} />} onClick={() => move(SHOW, putAway)} />
                </>
              }
            />
          </div>
        );
      })}
    </div>
  );
}

export namespace QuestionDock {
  export interface Props {
    /** Open and for the owner, oldest first. */
    questions: readonly QuestionView[];
    dock: ReturnType<typeof useQuestionDock>;
    roles: readonly Role[];
    /** To say which worker asks. */
    tasks: readonly TaskView[];
    /** Of the card in view, for the keys pressed in the message box. */
    handle: React.Ref<QuestionCard.Handle>;
    /** The last one was answered in here, and the focus went with it. */
    onEmpty: () => void;
  }
}
