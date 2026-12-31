import { Skeleton } from 'components/ui/Skeleton';
import { useTranslation } from 'react-i18next';
import cssClasses from './Project.skeleton.scss';

/** Two messages in the place where the newest ones will appear. */
export function Loading() {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.wrapper} role="status" aria-label={t('session.loading')}>
      {[0, 1].map(index => (
        <div key={index} className={cssClasses.message}>
          <Skeleton shape="title" />
          <Skeleton />
          <Skeleton className={cssClasses.last} />
        </div>
      ))}
    </div>
  );
}
