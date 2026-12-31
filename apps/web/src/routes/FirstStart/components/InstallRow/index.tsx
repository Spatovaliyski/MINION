import type { InstallView, ProviderId } from '@orc/contracts';
import { CircleCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { installState } from '../../installState';
import { AgentRow } from '../AgentRow';
import cssClasses from './InstallRow.scss';

/** One picked agent while the picked ones are installed. */
export function InstallRow({ provider, install, isWaiting }: InstallRow.Props) {
  const { t } = useTranslation();
  const name = t(`setup.program.${provider}`);
  const own = install?.name === provider ? install : null;

  if (own?.state === 'installing') {
    const { key, percent } = installState(own);
    return (
      <AgentRow provider={provider} hint={t(key, { percent })}>
        {/* Without a value it only shows that something is going on. */}
        <progress className={cssClasses.bar} aria-label={t('agents.progress', { name })} max={100} value={percent ?? undefined} />
      </AgentRow>
    );
  }
  if (own?.state === 'failed') {
    return (
      <AgentRow
        provider={provider}
        hint={
          <span className={cssClasses.problem} role="alert">
            {t(`agents.problem.${own.problem ?? 'failed'}`, { name })}
          </span>
        }
      />
    );
  }
  return (
    <AgentRow
      provider={provider}
      hint={t(`firstStart.maker.${provider}`)}
      end={
        isWaiting ? (
          <span className={cssClasses.next}>{t('firstStart.next')}</span>
        ) : (
          <span className={cssClasses.done}>
            <CircleCheck size={16} strokeWidth={2} aria-hidden />
            {t('firstStart.installed')}
          </span>
        )
      }
    />
  );
}

export namespace InstallRow {
  export interface Props {
    provider: ProviderId;
    /** Running or failed, of any program. */
    install: InstallView | null;
    isWaiting: boolean;
  }
}
