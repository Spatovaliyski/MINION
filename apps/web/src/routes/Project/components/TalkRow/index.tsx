import { Markdown } from 'components/Markdown';
import classnames from 'classnames';
import { ChevronRight, CornerDownRight, MessageCircleQuestionMark, MessageSquareShare } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './TalkRow.scss';

/** The first line that says something, without the marks of a heading or a list. */
const firstLine = (text: string): string => (text.trim().split('\n', 1)[0] ?? '').replace(/^(?:#+|[-*>])\s+/, '').replaceAll('**', '');

/** What two members of the team say to each other: who to whom and how it begins. Opens to the whole text. */
export function TalkRow({ from, to, task, text, answer, answeredBy, time, isOpen, onToggle }: TalkRow.Props) {
  const { t } = useTranslation();
  const id = React.useId();
  const isQuestion = answer !== undefined;
  const Icon = isQuestion ? MessageCircleQuestionMark : MessageSquareShare;
  const head = t(isQuestion ? 'session.talk.asked' : 'session.talk.told', { from, to });
  const answerer = answeredBy ?? t('session.talk.answer');

  return (
    <div>
      <button type="button" className={cssClasses.row} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} onClick={onToggle}>
        <span className={cssClasses.line}>
          <Icon size={14} strokeWidth={1.75} aria-hidden />
          <span className={cssClasses.who}>{head}</span>
          {!isOpen && <span className={cssClasses.start}>{firstLine(text)}</span>}
          <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(cssClasses.arrow, isOpen && cssClasses.open)} />
        </span>
        {isQuestion && !isOpen && (
          // By whether there is one, so that the answer comes in by itself.
          <span key={answer === null ? 'open' : 'answered'} className={classnames(cssClasses.line, cssClasses.answer)}>
            <CornerDownRight size={14} strokeWidth={1.75} aria-hidden />
            {answer === null ? (
              <span className={cssClasses.start}>{t('session.talk.no_answer')}</span>
            ) : (
              <>
                <span className={cssClasses.who}>{answerer}</span>
                <span className={cssClasses.start}>{firstLine(answer)}</span>
              </>
            )}
          </span>
        )}
      </button>
      {isOpen && (
        <div id={id} className={cssClasses.whole}>
          <p className={cssClasses.about}>
            {task !== null && t('session.talk.about', { title: task })} {time}
          </p>
          <Markdown text={text} />
          {isQuestion && (
            <>
              <p className={cssClasses.name}>{answer === null ? t('session.talk.no_answer') : answerer}</p>
              {answer !== null && <Markdown text={answer} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export namespace TalkRow {
  export interface Props {
    /** As people call them. */
    from: string;
    to: string;
    /** The title of the task it is about. */
    task: string | null;
    text: string;
    /** Left out when nothing was asked. Null while nobody has answered. */
    answer?: string | null | undefined;
    /** Null while that isn't certain: the owner may have been faster. */
    answeredBy: string | null;
    time: React.ReactNode;
    isOpen: boolean;
    onToggle: () => void;
  }
}
