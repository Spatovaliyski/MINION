import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { CircleX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './WholePage.scss';

/** What a page that threw while rendering turns into. A full load starts from a clean state. */
export function RouteError() {
  const { t } = useTranslation();
  return <EmptyPlaceholder icon={CircleX} isProblem role="main" className={cssClasses.page} message={t('common.crashed')} cta={{ message: t('common.go_home'), action: () => window.location.assign('/') }} />;
}
