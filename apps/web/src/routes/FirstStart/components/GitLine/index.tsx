import type { InstallView, SetupView } from '@orc/contracts';
import { Spinner } from 'components/ui/Spinner';
import { ArrowUpRight, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { installState } from '../../installState';
import cssClasses from './GitLine.scss';

/** The one program MINION itself needs, apart from the agents and as quiet as it can be. */
export function GitLine({ setup, install }: GitLine.Props) {
  const { t } = useTranslation();
  const git = setup?.programs.find(({ name }) => name === 'git');
  const own = install?.name === 'git' ? install : null;
  const isBusy = own?.state === 'installing' || !setup;
  const word = () => {
    if (!setup) return t('firstStart.git.looking');
    if (own?.state === 'installing') {
      const { key, percent } = installState(own);
      return t(key, { percent });
    }
    if (setup.ready || !git) return t('firstStart.installed');
    return t(git.offer ? 'firstStart.git.will' : 'firstStart.git.missing');
  };

  return (
    <div className={cssClasses.git}>
      <GitBranch size={16} strokeWidth={1.75} aria-hidden />
      <div className={cssClasses.words}>
        <p>{t('firstStart.git.why')}</p>
        {own?.state === 'installing' && own.phase === 'system' && <p className={cssClasses.more}>{t('agents.phase.system', { name: t('setup.program.git') })}</p>}
        {own?.state === 'failed' && (
          <p className={cssClasses.problem} role="alert">
            {t(`agents.problem.${own.problem ?? 'failed'}`, { name: t('setup.program.git') })}
          </p>
        )}
      </div>
      {isBusy && <Spinner size="sm" />}
      <span role="status">{word()}</span>
      {setup && !setup.ready && git && !git.offer && (
        <a href={git.installUrl} target="_blank" rel="noopener noreferrer">
          {t('setup.get', { name: t('setup.program.git') })}
          <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden />
        </a>
      )}
    </div>
  );
}

export namespace GitLine {
  export interface Props {
    /** Null until the computer was looked at. */
    setup: SetupView | null;
    install: InstallView | null;
  }
}
