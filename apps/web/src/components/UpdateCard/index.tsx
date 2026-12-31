import type { DesktopUpdate } from '@orc/contracts';
import { IconButton } from 'components/ui/IconButton';
import { useDesktopUpdate } from 'hooks/useDesktopUpdate';
import { Clock, Download, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './UpdateCard.scss';

const LOOKS: Record<Exclude<DesktopUpdate['step'], 'none'>, { action: string; Icon: typeof Clock }> = {
  available: { action: 'appMenu.update_available', Icon: Download },
  ready: { action: 'appMenu.update_ready', Icon: RotateCw },
  waiting: { action: 'appMenu.update_waiting', Icon: Clock },
};

/**
 * Offers a new version of the desktop app at the foot of the side bar. Nothing in a browser, and
 * nothing while there is none. A narrow window has no side bar: there UpdateButton does it.
 */
export function UpdateCard({ isSmall = false }: UpdateCard.Props) {
  const { t } = useTranslation();
  const { update, install } = useDesktopUpdate();

  if (!update) return null;
  const { version } = update;
  const { action, Icon } = LOOKS[update.step];
  const text = t(action, { version });

  if (isSmall) return <IconButton className={cssClasses.small} label={text} icon={<Icon size={16} strokeWidth={1.75} aria-hidden />} onClick={() => void install()} />;

  return (
    <button type="button" className={cssClasses.card} title={t('appMenu.update_title', { version })} onClick={() => void install()}>
      <span className={cssClasses.head}>
        <span className={cssClasses.title}>{t('appMenu.update_found')}</span>
        <span className={cssClasses.version}>{version}</span>
      </span>
      <span className={cssClasses.action}>
        <Icon size={14} strokeWidth={1.75} aria-hidden />
        {text}
      </span>
    </button>
  );
}

export namespace UpdateCard {
  export interface Props {
    /** For the small side bar. */
    isSmall?: boolean;
  }
}
