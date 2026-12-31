import { useTranslation } from 'react-i18next';
import cssClasses from './HomeScreen.scss';

/** How to get the app onto a phone's home screen, where it opens without the browser around it. */
export function HomeScreen() {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.wrapper}>
      <h2 className={cssClasses.heading}>{t('phone.home.title')}</h2>
      <p>{t('phone.home.iphone')}</p>
      <p>{t('phone.home.android')}</p>
    </div>
  );
}
