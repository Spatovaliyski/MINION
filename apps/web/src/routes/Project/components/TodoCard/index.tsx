import classnames from 'classnames';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { useStoredFlag } from 'hooks/useStoredFlag';
import { ChevronDown, CircleCheck, CircleDashed, CircleDot, LoaderCircle, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { ShownState, TodoProgress } from 'utils/todoProgress';
import cssClasses from './TodoCard.scss';

/** Keep in sync with `$breakpoint-compact` in styles/variables.scss. */
const WIDE = '(min-width: 960px)';
/** A phone starts folded and a wide window open, so each remembers its own. */
const KEYS = { phone: 'minion.todo-open.phone', wide: 'minion.todo-open' };

/** `stopped` stands still: nobody is at that step. */
const MARKS: Record<ShownState, LucideIcon> = { done: CircleCheck, doing: LoaderCircle, open: CircleDashed, stopped: CircleDot };

function Mark({ state }: { state: ShownState }) {
  const Icon = MARKS[state];
  return <Icon className={classnames(cssClasses.mark, cssClasses[state])} size={16} strokeWidth={1.75} aria-hidden />;
}

/** The agent's own plan for its work above the message box, as steps that are done, going on and to come. */
export function TodoCard({ progress, isBehind = false }: TodoCard.Props) {
  const { t } = useTranslation();
  const listId = React.useId();
  const list = React.useRef<HTMLOListElement>(null);
  const isPhone = !useMediaQuery(WIDE);
  const [isUnfolded, setIsUnfolded] = useStoredFlag(isPhone ? KEYS.phone : KEYS.wide, !isPhone);
  const isOpen = isUnfolded && !isBehind;
  const { steps, done, total, current } = progress;
  const at = steps.findIndex(({ state }) => state === 'doing' || state === 'stopped');

  // A long list scrolls in itself. Only its own position is set, so that the page never moves.
  React.useEffect(() => {
    const step = at < 0 ? undefined : list.current?.children[at];
    if (!isOpen || !list.current || !(step instanceof HTMLElement)) return;
    list.current.scrollTop = step.offsetTop - (list.current.clientHeight - step.offsetHeight) / 2;
  }, [at, isOpen, total]);

  const head = isOpen || at < 0 ? { title: t('todo.title'), count: t('todo.done', { done, total }) } : { title: steps[at]!.text, count: t('todo.place', { place: at + 1, total }) };
  const line = (
    <>
      {!isOpen && at >= 0 && <Mark state={steps[at]!.state} />}
      <span className={cssClasses.title}>{head.title}</span>
      <span className={cssClasses.count}>{head.count}</span>
    </>
  );

  return (
    <section className={cssClasses.card} aria-label={t('todo.title')}>
      {isBehind ? (
        <div className={cssClasses.head}>{line}</div>
      ) : (
        <button type="button" className={cssClasses.head} aria-expanded={isOpen} aria-controls={isOpen ? listId : undefined} onClick={() => setIsUnfolded(!isUnfolded)}>
          {line}
          <ChevronDown className={classnames(cssClasses.chevron, isOpen && cssClasses.up)} size={16} strokeWidth={1.75} aria-hidden />
        </button>
      )}
      {isOpen && (
        <ol ref={list} id={listId} className={cssClasses.steps}>
          {steps.map(({ text, state }, index) => (
            // Agents can write the same step twice.
            <li key={index} className={classnames(cssClasses.step, cssClasses[state])} aria-current={state === 'doing' ? 'step' : undefined}>
              <Mark state={state} />
              <span>
                <span className={cssClasses.hidden}>{t(`todo.state.${state}`)} </span>
                {text}
              </span>
            </li>
          ))}
        </ol>
      )}
      {/* The only part that is read out by itself, so that a change is heard once. */}
      <p role="status" className={cssClasses.hidden}>
        {current && t('todo.now', { step: current.text })}
      </p>
    </section>
  );
}

export namespace TodoCard {
  export interface Props {
    progress: TodoProgress;
    /** Something waits for the owner below it, which needs the room. Then it is one line. */
    isBehind?: boolean;
  }
}
