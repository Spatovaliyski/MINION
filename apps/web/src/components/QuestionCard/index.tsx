import type { QuestionView, Role } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { TextArea } from 'components/ui/TextArea';
import { useDecisions } from 'hooks/useDecisions';
import { MessageCircleQuestionMark } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { titleOf } from 'utils/roleChats';
import cssClasses from './QuestionCard.scss';

/** An agent's question. A suggested answer is sent with one press; writing another is always possible. */
export function QuestionCard({ question, roles = [] }: QuestionCard.Props) {
  const { t } = useTranslation();
  const { busy, answer } = useDecisions();
  const [text, setText] = React.useState('');

  if (question.answer !== null) {
    return (
      <div className={cssClasses.answered}>
        <p className={cssClasses.body}>{question.body}</p>
        <p className={cssClasses.body}>{t('needs.answered', { answer: question.answer })}</p>
      </div>
    );
  }

  return (
    <Card className={classnames(cssClasses.card, question.audience === 'owner' && cssClasses.yours)} role="group" aria-label={t('needs.kind.question')}>
      <div className={cssClasses.header}>
        <MessageCircleQuestionMark size={16} strokeWidth={1.75} aria-hidden />
        <p className={cssClasses.body}>{question.body}</p>
      </div>
      {question.audience === 'lead' && (
        <div className={cssClasses.note}>
          {question.askedRole === null ? t('needs.asked_manager') : t('needs.asked_role', { role: titleOf(roles, question.askedRole) })}
        </div>
      )}
      {question.taskIds.length > 0 && <div className={cssClasses.note}>{t('needs.blocks', { count: question.taskIds.length })}</div>}
      {question.options.length > 0 && (
        <div className={cssClasses.options}>
          {question.options.map(option => (
            <Button key={option} size="sm" className={cssClasses.option} disabled={busy} onClick={() => void answer(question.id, option)}>
              {option}
            </Button>
          ))}
        </div>
      )}
      <form
        className={cssClasses.form}
        onSubmit={event => {
          event.preventDefault();
          if (text.trim() !== '') void answer(question.id, text.trim());
        }}
      >
        <TextArea label={t('needs.answer')} rows={2} value={text} onChange={event => setText(event.target.value)} />
        <Button type="submit" size="sm" kind="primary" loading={busy} disabled={text.trim() === ''}>
          {t('needs.send_answer')}
        </Button>
      </form>
    </Card>
  );
}

export namespace QuestionCard {
  export interface Props {
    question: QuestionView;
    /** To name the one that was asked instead of the owner. Not needed where only the owner's questions are. */
    roles?: readonly Role[];
  }
}
