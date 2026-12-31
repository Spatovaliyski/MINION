import { Button } from 'components/ui/Button';
import { useConnection } from 'hooks/useLive';
import { useTranslation } from 'react-i18next';
import cssClasses from './ConnectionNotice.scss';

/** Old data on screen must never pass for current, so being offline is said across the page. */
export function ConnectionNotice() {
  const { t } = useTranslation();
  const { connection, outdated, reconnect } = useConnection();

  if (outdated) {
    // Not reloaded by itself: that would throw away a half-written message.
    return (
      <div className={cssClasses.notice} role="status">
        <span>{t('connection.outdated')}</span>
        <Button size="sm" onClick={() => window.location.reload()}>
          {t('connection.reload')}
        </Button>
      </div>
    );
  }
  if (connection !== 'offline') return null;
  return (
    <div className={cssClasses.notice} role="status">
      <span>{t('connection.offline_banner')}</span>
      <Button size="sm" onClick={reconnect}>
        {t('connection.try_again')}
      </Button>
    </div>
  );
}
