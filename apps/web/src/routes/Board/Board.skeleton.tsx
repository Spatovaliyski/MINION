import { Skeleton } from 'components/ui/Skeleton';
import { useTranslation } from 'react-i18next';
import cssClasses from './Board.skeleton.scss';

/** Lanes with a card each, where the first tasks will appear. */
export function Loading() {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.wrapper} role="status" aria-label={t('board.loading')}>
      {[0, 1, 2, 3].map(index => (
        <div key={index} className={cssClasses.column}>
          <Skeleton shape="title" />
          <Skeleton shape="block" />
        </div>
      ))}
    </div>
  );
}
