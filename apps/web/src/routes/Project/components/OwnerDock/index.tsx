import { roleOf, taskIdOf, type QuestionView, type Sender } from '@orc/contracts';
import { ApprovalCard } from 'components/ApprovalCard';
import { MainDecision } from 'components/MainDecision';
import { QuestionCard } from 'components/QuestionCard';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { ChevronLeft, ChevronRight, CircleAlert, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { DecisionsService } from 'services/Decisions';
import { questionKey, type DockItem } from 'utils/dockItems';
import { focusIfLost } from 'utils/focus';
import type { ProjectData } from 'utils/liveViews';
import { roleNameOf, titleOf } from 'utils/roleChats';
import { useAnswers } from '../../hooks/useAnswers';
import type { useOwnerDock } from '../../hooks/useOwnerDock';
import { TaskCard } from './components/TaskCard';
import cssClasses from './OwnerDock.scss';

/** Where the focus goes when what had it goes away. */
const CARD = '[data-shown] [role="group"]';
const SHOW = '[data-show]';
const SEND_ALL = '[data-send-all]';
const stepTo = (by: 1 | -1) => `[data-shown] [data-step="${by}"]`;

/**
 * A press this soon after the card has changed was meant for the one before it, or for what the dock has
 * pushed away: nobody reads and reacts faster. Keep in sync with the fade in OwnerDock.scss.
 */
const SETTLE_MS = 600;
const PRESS_KEYS: readonly string[] = ['Enter', ' '];

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** Everything that waits for the owner's answer or decision, one at a time, above the message box wherever the conversation is scrolled to. */
export function OwnerDock({ items, dock, data, namesAsker, handle, onEmpty }: OwnerDock.Props) {
  const { t } = useTranslation();
  const { current, index, isAway, asked, putAway, show, step } = dock;
  const { roles, tasks, sessions } = data;
  const questions = items.flatMap(item => (item.kind === 'question' ? [item.question] : []));
  const answers = useAnswers(data.project.id, questions);
  const root = React.useRef<HTMLDivElement>(null);
  const card = React.useRef<QuestionCard.Handle>(null);
  /** Set while the owner moves the card, which is about to take away what has the focus. */
  const nextFocus = React.useRef<string | null>(null);
  /** The focus is in here, or was until its card went away: the browser doesn't tell where a lost focus was. */
  const hasFocus = React.useRef(false);
  const isLastKept = React.useRef(false);
  const inView = current !== null && !isAway ? current.key : null;
  const change = React.useRef({ to: inView, at: -Infinity, isOwn: false });

  // Before the browser draws the new card, so that no press gets to it unguarded. What is there from the start replaces nothing.
  React.useLayoutEffect(() => {
    if (change.current.to !== inView) change.current = { to: inView, at: performance.now(), isOwn: nextFocus.current !== null };
  }, [inView]);

  React.useEffect(() => {
    const to = nextFocus.current;
    nextFocus.current = null;
    if (to !== null) return root.current?.querySelector<HTMLElement>(to)?.focus();
    if (!hasFocus.current) return;
    // Decided here or elsewhere, in which time the owner may have gone on with something else.
    const next = root.current?.querySelector<HTMLElement>(`${CARD}, ${SHOW}`);
    if (next) return focusIfLost(next);
    hasFocus.current = false;
    onEmpty();
    // Only when another card takes the place, not when the page passes another function.
  }, [inView, isAway]);

  React.useEffect(() => {
    if (asked > 0) root.current?.querySelector<HTMLElement>(CARD)?.focus();
  }, [asked]);

  /** `count`: how many presses in a row this is. The second one of a double click was not meant for the card that the first one brought. */
  const isTooSoon = (count = 1) => performance.now() - change.current.at < SETTLE_MS && (!change.current.isOwn || count > 1);
  const guard = (event: React.SyntheticEvent, count?: number) => {
    // The buttons that only move the card decide nothing.
    if (!isTooSoon(count) || !(event.target as Element).closest('[data-shown]') || (event.target as Element).closest('[data-tools]')) return;
    event.preventDefault();
    event.stopPropagation();
  };

  React.useImperativeHandle(handle, () => ({
    sendByKeys: () => {
      if (isTooSoon()) return;
      if (answers.isBundle && answers.given.size === questions.length) void sendAll();
      else card.current?.sendByKeys();
    },
  }));

  const focusSend = () => root.current?.querySelector<HTMLElement>(SEND_ALL)?.focus();
  // Only now is the button that sends them no longer disabled.
  React.useEffect(() => {
    if (isLastKept.current) focusSend();
    isLastKept.current = false;
  }, [answers.given.size]);

  const move = (focus: string, action: () => void) => {
    nextFocus.current = focus;
    action();
  };

  const sendAll = async () => {
    // What stays has the focus next, or else the message box, see above.
    if (answers.given.size > 0 && !answers.busy) await answers.send();
  };

  /** Keeps it, and goes on with the next question that has no answer yet. After the last one only sending is left. */
  const keep = (question: QuestionView, answer: DecisionsService.Answer | null) => {
    answers.keep(question.id, answer);
    if (answer === null) return;
    const at = questions.indexOf(question);
    const next = [...questions.slice(at + 1), ...questions.slice(0, at)].find(({ id }) => !answers.given.has(id));
    if (next) move(CARD, () => show(questionKey(next)));
    else if (answers.given.has(question.id)) focusSend();
    else isLastKept.current = true;
  };
  const bundleOf = (question: QuestionView): QuestionCard.Bundle | undefined =>
    answers.isBundle
      ? { kept: answers.given.get(question.id) ?? null, isLast: questions.every(({ id }) => id === question.id || answers.given.has(id)), busy: answers.busy, onKeep: answer => keep(question, answer) }
      : undefined;

  const nameOf = (address: Sender): string | undefined => {
    const task = tasks.find(({ id }) => id === taskIdOf(address));
    if (task) return t('needs.asked_by', { role: titleOf(roles, task.role), task: task.title });
    const role = roleOf(address);
    // Most questions are the Manager's, which goes without saying in its chat.
    return role === null ? undefined : t('needs.asked_by_role', { role: roleNameOf(roles, role, t) });
  };

  const askerOf = (item: DockItem): string | undefined => {
    if (!namesAsker || item.kind === 'task' || item.kind === 'main') return undefined;
    if (item.kind === 'question') return nameOf(item.question.askedBy);
    const { taskId, turnId, detail } = item.approval;
    const task = tasks.find(({ id }) => id === taskId);
    // Its card is named after the task already.
    if (task && detail.kind === 'merge') return t('needs.made_by', { role: titleOf(roles, task.role) });
    if (task) return t('needs.asked_by', { role: titleOf(roles, task.role), task: task.title });
    const asking = turnId === null ? undefined : sessions.find(({ runningTurn }) => runningTurn?.id === turnId);
    return asking && t('needs.asked_by_role', { role: roleNameOf(roles, asking.role, t) });
  };

  const tools = (
    <div className={cssClasses.tools} data-tools>
      {items.length > 1 && (
        <>
          <IconButton label={t('needs.previous')} icon={<ChevronLeft {...ICON} />} data-step="-1" onClick={() => move(stepTo(-1), () => step(-1))} />
          <span className={cssClasses.place}>{t('needs.place', { place: index + 1, all: items.length })}</span>
          <IconButton label={t('needs.next')} icon={<ChevronRight {...ICON} />} data-step="1" onClick={() => move(stepTo(1), () => step(1))} />
        </>
      )}
      <IconButton label={t('needs.put_away')} icon={<X {...ICON} />} onClick={() => move(SHOW, putAway)} />
    </div>
  );

  const cardOf = (item: DockItem, isShown: boolean) => {
    const common = { className: cssClasses.card, tools };
    switch (item.kind) {
      case 'approval':
        return <ApprovalCard approval={item.approval} asker={askerOf(item)} {...common} />;
      case 'question':
        return <QuestionCard question={item.question} asker={askerOf(item)} handle={isShown ? card : undefined} bundle={bundleOf(item.question)} {...common} />;
      case 'main':
        return <MainDecision need={item.need} {...common} />;
      case 'task':
        return <TaskCard task={item.task} need={item.need} data={data} {...common} />;
    }
  };

  return (
    <div
      ref={root}
      onClickCapture={event => guard(event, event.detail)}
      onKeyDownCapture={event => PRESS_KEYS.includes(event.key) && guard(event)}
      onFocus={() => {
        hasFocus.current = true;
      }}
      onBlur={event => {
        // A button that is greyed out while its answer is on its way loses the focus too.
        if (!event.target.matches(':disabled')) hasFocus.current = false;
      }}
    >
      {current && isAway && (
        <Button kind="ghost" size="sm" className={cssClasses.away} data-show icon={<CircleAlert {...ICON} />} onClick={() => move(CARD, () => show(current.key))}>
          <span className={cssClasses.count}>{t('needs.waiting', { count: items.length })}</span>
          {t('needs.show')}
        </Button>
      )}
      {items.map(item => {
        const isShown = item.key === inView;
        // Questions stay mounted, so that what is ticked in one is still there after a look at another. The others hold nothing, and would load their changes.
        if (!isShown && item.kind !== 'question') return null;
        return (
          <div key={item.key} className={cssClasses.shown} hidden={!isShown} data-shown={isShown || undefined}>
            {cardOf(item, isShown)}
          </div>
        );
      })}
      {answers.isBundle && current?.kind === 'question' && !isAway && (
        <div className={cssClasses.bundle}>
          <p role="status">{t('needs.bundle', { number: answers.given.size, all: questions.length })}</p>
          <Button kind={answers.given.size === questions.length ? 'primary' : 'secondary'} size="sm" loading={answers.busy} disabled={answers.given.size === 0} data-send-all onClick={() => void sendAll()}>
            {t('needs.send_answers', { count: answers.given.size })}
          </Button>
        </div>
      )}
    </div>
  );
}

export namespace OwnerDock {
  export interface Props {
    /** From `dockItems`. */
    items: readonly DockItem[];
    dock: ReturnType<typeof useOwnerDock>;
    /** Of the project, to say who asks and for which task. */
    data: ProjectData;
    /** False in the chat of the agent that asks. */
    namesAsker: boolean;
    /** Of the question in view, for the keys pressed in the message box. Does nothing while something else is in view. */
    handle: React.Ref<QuestionCard.Handle>;
    /** The last one was decided in here, and the focus went with it. */
    onEmpty: () => void;
  }
}
