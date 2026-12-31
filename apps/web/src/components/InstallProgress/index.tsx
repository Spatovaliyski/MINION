import type { InstallView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import { formatBytes } from 'utils/quantity';
import cssClasses from './InstallProgress.scss';

/** How far an install is, with a way to stop it, or why it failed. */
export function InstallProgress({ install, stopping, onStop }: InstallProgress.Props) {
  const { t } = useTranslation();
  const isInstalling = install.state === 'installing';
  const stopRef = React.useRef<HTMLButtonElement>(null);
  const name = t(`setup.program.${install.name}`);

  // The button that started it is gone.
  React.useEffect(() => {
    if (isInstalling) focusIfLost(stopRef.current);
  }, [isInstalling]);

  if (!isInstalling) {
    return (
      <p className={cssClasses.problem} role="alert">
        {t(`agents.problem.${install.problem ?? 'failed'}`, { name })}
      </p>
    );
  }

  const isDownloading = install.phase === 'downloading';
  return (
    <div className={cssClasses.waiting}>
      {/* The numbers stay outside, or a screen reader would read them out twice a second. */}
      <p>
        <span role="status">{t(`agents.phase.${install.phase}`, { name })}</span>
        {isDownloading && install.totalBytes !== null && <span className={cssClasses.amount}>{t('agents.amount', { received: formatBytes(install.receivedBytes), total: formatBytes(install.totalBytes) })}</span>}
      </p>
      {/* Without a value it only shows that something is going on. */}
      <progress className={cssClasses.bar} aria-label={t('agents.progress', { name })} max={install.totalBytes ?? undefined} value={isDownloading && install.totalBytes !== null ? install.receivedBytes : undefined} />
      <Button ref={stopRef} size="sm" loading={stopping} onClick={onStop}>
        {t('agents.stop')}
      </Button>
    </div>
  );
}

export namespace InstallProgress {
  export interface Props {
    /** Running or failed. */
    install: InstallView;
    stopping: boolean;
    onStop: () => void;
  }
}
