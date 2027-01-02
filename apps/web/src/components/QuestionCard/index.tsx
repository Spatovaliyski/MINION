import type { QuestionView, Role } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { TextArea } from 'components/ui/TextArea';
import { useDecisions } from 'hooks/useDecisions';
import { useDraft } from 'hooks/useDraft';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { CornerDownRight, MessageCircleQuestionMark, PenLine } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { DecisionsService } from 'services/Decisions';
import { splitQuestion } from 'utils/question';
import { titleOf } from 'utils/roleChats';
import { isCommandEnter } from 'utils/shortcuts';
import { Choices } from './components/Choices';
import { answerKeys, Keys } from './components/Keys';
import cssClasses from './QuestionCard.scss';

/** What it was about, the least of all that is said here. */
function Background({ texts }: { texts: readonly (string | null)[] }) {
  return texts.map((text, index) => text && <p key={index} className={cssClasses.background}>{text}</p>);
}

function Answered({ question, answer }: { question: QuestionView; answer: string }) {
  const { t } = useTranslation();
  const { question: asked, background, isClear } = splitQuestion(question.body);
  return (
    <div className={cssClasses.answered}>
      <p className={classnames(cssClasses.asked, isClear ? cssClasses.clear : cssClasses.plain)}>{asked}</p>
      <p className={cssClasses.answer}>
        <CornerDownRight size={14} strokeWidth={1.75} aria-hidden />
        <span>
          <span className={cssClasses.hidden}>{t('needs.answered')} </span>
          {answer}
        </span>
      </p>
      <Background texts={[question.context, background]} />
    </div>
  );
}

function Open({ question, roles = [], asker, tools, className, handle, bundle }: QuestionCard.Props) {
  const { t } = useTranslation();
  const { busy: isSending, answer } = useDecisions();
  const busy = isSending || bundle?.busy === true;
  const kept = bundle?.kept ?? null;
  // Beside the unsent messages, so that it survives a look at another page and is the same in every place that shows the card.
  const { text, setDraft } = useDraft(`question/${question.id}`);
  const [chosen, setChosen] = React.useState<readonly string[]>(question.multiple ? (kept?.chosen ?? []) : []);
  const [isWriting, setIsWriting] = React.useState(false);
  // The Enter key of a phone starts a new line, as in the message box.
  const isTouch = useMediaQuery('(pointer: coarse)');
  const input = React.useRef<HTMLTextAreaElement>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  const { options, multiple } = question;
  const { question: asked, background, isClear } = splitQuestion(question.body);
  const own = text.trim();
  const hasField = options.length === 0 || isWriting || own !== '';

  const send = async (given: DecisionsService.Answer) => {
    if (bundle) return bundle.onKeep(given);
    if (await answer(question.id, given)) setDraft('');
  };

  /** What was kept is no longer what stands here. */
  const changed = () => {
    if (kept) bundle?.onKeep(null);
  };

  /** What was ticked and written, or null while that is nothing. */
  const composed: DecisionsService.Answer | null =
    chosen.length === 0 && own === '' ? null : { ...(chosen.length > 0 && { chosen: [...chosen] }), ...(own !== '' && { answer: own }) };
  const recommended = multiple ? undefined : options.find(option => option.recommended);
  /** What the keys send: what the owner has decided or put together, and otherwise what is recommended. */
  const byKeys = kept ?? composed ?? (recommended ? { chosen: [recommended.label] } : null);

  React.useImperativeHandle(handle, () => ({
    sendByKeys: () => {
      if (byKeys && !busy) void send(byKeys);
    },
  }));

  // Not on mount: only a press on the button that opens the field takes the focus there.
  React.useEffect(() => {
    if (isWriting) input.current?.focus();
  }, [isWriting]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    // On the buttons that only move the card, the keys do what they do on any button.
    if (!isCommandEnter(event.nativeEvent) || toolbar.current?.contains(event.target as Node)) return;
    event.preventDefault();
    // In an empty field somebody is about to write something else than what is recommended.
    if (event.repeat || busy || (event.target === input.current && composed === null)) return;
    if (byKeys) void send(byKeys);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (composed && !busy) void send(composed);
  };

  const sendButton = (
    <Button type="submit" kind={multiple && !kept ? 'primary' : 'secondary'} loading={busy} disabled={composed === null || kept !== null} aria-keyshortcuts={composed && !kept ? answerKeys() : undefined}>
      {t(!bundle ? 'needs.send_answer' : kept ? 'needs.kept' : bundle.isLast ? 'needs.keep_answer' : 'needs.next_question')}
      {composed && !kept && <Keys />}
    </Button>
  );

  return (
    <Card
      className={classnames(cssClasses.card, question.audience === 'owner' && cssClasses.yours, className)}
      role="group"
      aria-label={t(question.audience === 'owner' ? 'needs.question_for_you' : 'needs.kind.question')}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className={cssClasses.header}>
        <MessageCircleQuestionMark size={14} strokeWidth={1.75} aria-hidden />
        <span className={cssClasses.kind}>{t(question.audience === 'owner' ? 'needs.question_for_you' : 'needs.kind.question')}</span>
        {tools && (
          <div ref={toolbar} className={cssClasses.tools}>
            {tools}
          </div>
        )}
      </div>
      <div className={cssClasses.main}>
        {question.context !== null && <p className={classnames(cssClasses.background, cssClasses.context)}>{question.context}</p>}
        <div className={cssClasses.text}>
          <p className={classnames(cssClasses.asked, isClear ? cssClasses.clear : cssClasses.plain)}>{asked}</p>
          <Background texts={[background]} />
        </div>
        {options.length > 0 && (
          <Choices
            question={question}
            chosen={multiple ? chosen : (kept?.chosen ?? [])}
            disabled={busy}
            hasKeys={composed === null && kept === null}
            onChoose={label => (kept?.chosen?.includes(label) ? changed() : void send({ chosen: [label] }))}
            onToggle={label => {
              changed();
              setChosen(chosen.includes(label) ? chosen.filter(other => other !== label) : [...chosen, label]);
            }}
          />
        )}
        {question.audience === 'lead' && (
          <p className={cssClasses.background}>
            {question.askedRole === null ? t('needs.asked_manager') : t('needs.asked_role', { role: titleOf(roles, question.askedRole) })}
          </p>
        )}
        {asker !== undefined && <p className={cssClasses.background}>{asker}</p>}
        {question.taskIds.length > 0 && <p className={cssClasses.background}>{t('needs.blocks', { count: question.taskIds.length })}</p>}
      </div>
      <form className={cssClasses.form} onSubmit={submit}>
        {hasField ? (
          <TextArea
            ref={input}
            className={cssClasses.own}
            label={t('needs.answer')}
            hideLabel
            placeholder={t(multiple ? 'needs.add_placeholder' : 'needs.answer_placeholder')}
            rows={1}
            value={text}
            onChange={event => {
              changed();
              setDraft(event.target.value);
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || isTouch || event.nativeEvent.isComposing || isCommandEnter(event.nativeEvent)) return;
              submit(event);
            }}
          />
        ) : (
          <Button kind="ghost" size="sm" className={cssClasses.write} icon={<PenLine size={14} strokeWidth={1.75} aria-hidden />} onClick={() => setIsWriting(true)}>
            {t(multiple ? 'needs.add_own' : 'needs.write_own')}
          </Button>
        )}
        {(multiple || hasField) && sendButton}
      </form>
    </Card>
  );
}

/**
 * An agent's question, open or answered. A suggested answer is sent with one press, or several are
 * ticked and sent together. Writing another answer is always possible.
 */
export function QuestionCard(props: QuestionCard.Props) {
  const { question } = props;
  return question.answer === null ? <Open {...props} /> : <Answered question={question} answer={question.answer} />;
}

export namespace QuestionCard {
  export interface Handle {
    /** For the keys pressed elsewhere: sends what is chosen or written, or else the recommended option. Nothing without either. */
    sendByKeys: () => void;
  }
  export interface Bundle {
    kept: DecisionsService.Answer | null;
    /** No other one is without an answer. */
    isLast: boolean;
    /** All of them are on their way. */
    busy: boolean;
    /** Null takes it back. */
    onKeep: (answer: DecisionsService.Answer | null) => void;
  }
  export interface Props {
    question: QuestionView;
    /** To name the one that was asked instead of the owner. Not needed where only the owner's questions are. */
    roles?: readonly Role[];
    /** Who asks, where that is not clear from the place. */
    asker?: string | undefined;
    /** Buttons at the top right that move or close the card. */
    tools?: React.ReactNode;
    className?: string | undefined;
    /** One of several that are answered together: its answer is kept and not sent. */
    bundle?: Bundle | undefined;
    handle?: React.Ref<Handle> | undefined;
  }
}
