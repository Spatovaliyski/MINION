import type { Id, Ms, TimelineItem, TokenUse } from '@orc/contracts';
import { Spinner } from 'components/ui/Spinner';
import classnames from 'classnames';
import { useNow } from 'hooks/useNow';
import { ChevronRight, CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { formatElapsed, formatTokensShort } from 'utils/quantity';
import { toolText } from 'utils/toolText';
import { currentStep, type CurrentStep } from 'utils/transcript';
import { StepOutput } from '../Step';
import cssClasses from './NowRow.scss';

const textOf = (step: CurrentStep, now: Ms, t: TFunction): string => {
  switch (step.kind) {
    case 'tool': {
      const does = toolText(t, step.step.name);
      return step.step.summary ? `${does} · ${step.step.summary}` : does;
    }
    case 'file':
      return step.file === null ? t('session.live.file_unnamed') : t('session.live.file', { file: step.file });
    case 'retrying': {
      const why = t(`session.live.retrying.${step.why}`);
      return step.until !== null && step.until > now ? t('session.live.again_in', { why, time: formatElapsed(step.until - now) }) : t('session.live.again', { why });
    }
    default:
      return t(`session.live.${step.kind}`);
  }
};

/** The end of a turn that runs: the step it is at and for how long, which changes in place. */
export function NowRow({ turn, items, isOpen, onToggle }: NowRow.Props) {
  const { t } = useTranslation();
  const now = useNow(1000);
  const step = currentStep(items, turn.id);
  const text = textOf(step, now, t);
  const tool = step.kind === 'tool' ? step.step : null;
  // It stands still until the owner has decided, which a turning ring would hide.
  const isOwners = step.kind === 'approval';
  const tokens = turn.usage && Object.values(turn.usage).reduce((sum, count) => sum + count, 0);
  const label = (
    // By its text, so that each new step comes in by itself.
    <span key={text} className={classnames(cssClasses.text, cssClasses.fresh)} title={text}>
      {text}
    </span>
  );

  return (
    <div>
      <div className={classnames(cssClasses.row, isOwners && cssClasses.yours)}>
        <span className={cssClasses.icon}>{isOwners ? <CircleAlert size={14} strokeWidth={2} aria-hidden /> : <Spinner size="sm" />}</span>
        {tool?.hasOutput ? (
          <button type="button" className={cssClasses.fold} aria-expanded={isOpen} aria-label={t('session.output.open', { step: text })} onClick={onToggle}>
            {label}
            <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(isOpen && cssClasses.open)} />
          </button>
        ) : (
          label
        )}
        {/* The clock of the step, and behind it that of the whole turn. */}
        <span className={cssClasses.time}>{step.since !== null && formatElapsed(now - step.since)}</span>
        <span className={cssClasses.whole}>
          {t('session.live.whole_turn', { time: formatElapsed(now - turn.startedAt) })}
          {tokens != null && ` · ${t('todo.tokens', { number: formatTokensShort(tokens) })}`}
        </span>
      </div>
      {tool?.hasOutput && isOpen && <StepOutput step={tool} name={text} />}
    </div>
  );
}

export namespace NowRow {
  export interface Turn {
    id: Id;
    startedAt: Ms;
    /** Of this turn so far. Left out while nobody has said it. */
    usage?: TokenUse | null | undefined;
  }
  export interface Props {
    turn: Turn;
    items: readonly TimelineItem[];
    /** The output of the current step is shown. */
    isOpen: boolean;
    onToggle: () => void;
  }
}
