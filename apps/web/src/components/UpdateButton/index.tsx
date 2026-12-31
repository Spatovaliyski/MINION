import type { DesktopUpdate } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { useDesktopUpdate } from 'hooks/useDesktopUpdate';
import { Clock, Download, RotateCw } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './UpdateButton.scss';

const LOOKS: Record<Exclude<DesktopUpdate['step'], 'none'>, { label: string; Icon: typeof Clock }> = {
  available: { label: 'appMenu.update_available', Icon: Download },
  ready: { label: 'appMenu.update_ready', Icon: RotateCw },
  waiting: { label: 'appMenu.update_waiting', Icon: Clock },
};

/** Offers a new version of the desktop app where there is no side bar for UpdateCard. Nothing in a browser, and nothing while there is none. */
export function UpdateButton() {
  const { t } = useTranslation();
  const { update, install } = useDesktopUpdate();

  if (!update) return null;
  const { label, Icon } = LOOKS[update.step];
  const text = t(label, { version: update.version });
  return (
    <Button size="sm" icon={<Icon strokeWidth={1.75} aria-hidden />} aria-label={text} title={t('appMenu.update_title', { version: update.version })} onClick={() => void install()}>
      <span className={cssClasses.text}>{text}</span>
    </Button>
  );
}
