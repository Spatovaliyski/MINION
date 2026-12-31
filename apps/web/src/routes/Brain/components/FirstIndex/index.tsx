import type { BrainStatus } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { Check, Circle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './FirstIndex.scss';

const STEPS = ['never', 'indexing', 'ready'] as const;

/**
 * In place of the map before there is one. The PC reports no counts while it reads, so the
 * steps say how far it is, and nothing pretends to know how long it takes.
 */
export function FirstIndex({ project, status, isStarting, onStart }: FirstIndex.Props) {
  const { t } = useTranslation();
  const { state } = status;

  if (state === 'failed') {
    return (
      <div className={cssClasses.wrapper} role="alert">
        <h3 className={cssClasses.title}>{t('brain.first.failed')}</h3>
        {status.error && <p className={cssClasses.error}>{status.error}</p>}
        <Button kind="primary" loading={isStarting} onClick={onStart}>
          {t('brain.first.try_again')}
        </Button>
      </div>
    );
  }

  const at = STEPS.indexOf(state);
  return (
    <div className={cssClasses.wrapper}>
      <h3 className={cssClasses.title}>{t('brain.first.title', { project })}</h3>
      <p className={cssClasses.text}>{t('brain.first.text')}</p>
      <ol className={cssClasses.steps}>
        {STEPS.map((step, i) => (
          <li key={step} className={classnames(cssClasses.step, i <= at && cssClasses.reached)} aria-current={i === at ? 'step' : undefined}>
            {i < at ? <Check size={16} strokeWidth={2} aria-hidden /> : i === at ? <Spinner /> : <Circle size={16} strokeWidth={1.75} aria-hidden />}
            {t(`brain.first.step.${step}`)}
          </li>
        ))}
      </ol>
      {state === 'never' && (
        <Button loading={isStarting} onClick={onStart}>
          {t('brain.first.start')}
        </Button>
      )}
    </div>
  );
}

export namespace FirstIndex {
  export interface Props {
    /** The project's name. */
    project: string;
    status: BrainStatus;
    isStarting: boolean;
    onStart: () => void;
  }
}
