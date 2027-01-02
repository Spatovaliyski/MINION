import { PictureThumbnails } from 'components/PictureThumbnails';
import { Spinner } from 'components/ui/Spinner';
import classnames from 'classnames';
import { useConnection } from 'hooks/useLive';
import { useToolOutput } from 'hooks/useToolOutput';
import { ChevronRight } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { storedPictures } from 'utils/pictures';
import { formatSpan } from 'utils/quantity';
import { toolIcon, toolText } from 'utils/toolText';
import type { ToolStep } from 'utils/transcript';
import cssClasses from './Step.scss';

/** What took less is done in no time, and a number would only distract. */
const SPAN_SHOWN_MS = 3000;

/** The end of what a step printed. Follows it while it runs. */
export function StepOutput({ step, name }: { step: ToolStep; name: string }) {
  const { t } = useTranslation();
  const { output, error } = useToolOutput(step.turnId, step.callId, step.status === 'running');
  const box = React.useRef<HTMLPreElement>(null);
  const text = output?.text;

  // The end is what tells how it went.
  React.useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);

  if (error && !output) return <p className={classnames(cssClasses.output, cssClasses.note)}>{t('session.output.load_failed')}</p>;
  if (!output) return <Spinner size="sm" />;
  return (
    <div className={cssClasses.output}>
      {output.isCut && <p className={cssClasses.note}>{t('session.output.cut')}</p>}
      {/* Focusable, so the arrow keys scroll it. */}
      <pre ref={box} className={cssClasses.text} role="region" aria-label={t('session.output.label', { step: name })} tabIndex={0}>
        {output.text || t('session.output.empty')}
      </pre>
    </div>
  );
}

/** One thing an agent did: what, with which target, how long it took, and what it printed. */
export function Step({ step, isOpen, onToggle }: Step.Props) {
  const { t } = useTranslation();
  const does = toolText(t, step.name);
  const name = step.summary ? `${does} · ${step.summary}` : does;
  const hasFailed = step.status === 'failed';
  // Offline nothing new arrives, so a turning spinner would claim more than is known.
  const isStale = useConnection().connection === 'offline' && step.status === 'running';
  const Icon = toolIcon(step.name);
  const span = step.endedAt === undefined ? 0 : step.endedAt - step.at;
  const picture = step.summary ? { name: step.summary } : {};

  return (
    <div>
      <div className={classnames(cssClasses.line, hasFailed && cssClasses.failed)}>
        <span className={cssClasses.icon}>{step.status === 'running' && !isStale ? <Spinner size="sm" /> : <Icon size={14} strokeWidth={1.75} aria-hidden />}</span>
        {step.hasOutput ? (
          <button type="button" className={cssClasses.fold} aria-expanded={isOpen} aria-label={t('session.output.open', { step: name })} title={step.summary || does} onClick={onToggle}>
            <span className={cssClasses.name}>{name}</span>
            <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(isOpen && cssClasses.open)} />
          </button>
        ) : (
          <span className={cssClasses.name} title={step.summary || does}>
            {name}
          </span>
        )}
        {/* Success is the normal case and needs no word. */}
        {(hasFailed || step.status === 'unknown') && <span className={cssClasses.word}>{t(`session.step_status.${step.status}`)}</span>}
        {isStale && <span className={cssClasses.word}>{t('session.step_status.offline')}</span>}
        {span >= SPAN_SHOWN_MS && <span className={cssClasses.span}>{formatSpan(span)}</span>}
      </div>
      {/* The copy is kept for some time only. After that the line alone says what was read. */}
      {step.picture && <PictureThumbnails className={cssClasses.seen} pictures={storedPictures([step.picture]).map(stored => ({ ...stored, ...picture }))} hidesMissing />}
      {step.hasOutput && isOpen && <StepOutput step={step} name={name} />}
    </div>
  );
}

export namespace Step {
  export interface Props {
    step: ToolStep;
    /** Its output is shown. */
    isOpen: boolean;
    onToggle: () => void;
  }
}
