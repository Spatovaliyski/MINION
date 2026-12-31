import { useTranslation } from 'react-i18next';
import type { LeadNaming } from 'utils/roleChats';
import cssClasses from './Welcome.scss';

/** Above the message box of a project in which nothing has happened yet. */
export function Welcome({ naming }: Welcome.Props) {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.welcome}>
      <h2>{t('session.first.title')}</h2>
      <p>{t('session.first.text', naming)}</p>
    </div>
  );
}

export namespace Welcome {
  export interface Props {
    /** What the Manager is called. */
    naming: LeadNaming;
  }
}
