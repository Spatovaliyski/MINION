import { useTranslation } from 'react-i18next';
import { isMacLike } from 'utils/shortcuts';
import cssClasses from './Keys.scss';

/** For `aria-keyshortcuts` of the button that these keys press. */
export const answerKeys = (): string => (isMacLike() ? 'Meta+Enter' : 'Control+Enter');

/** The keys that send an answer. Not shown where there is only a finger, and never read out: the button names them itself. */
export function Keys() {
  const { t } = useTranslation();
  return (
    <span className={cssClasses.keys} aria-hidden>
      <kbd className={cssClasses.key}>{t(isMacLike() ? 'shortcuts.command_key_mac' : 'shortcuts.command_key')}</kbd>
      <kbd className={cssClasses.key}>{t('needs.enter_key')}</kbd>
    </span>
  );
}
