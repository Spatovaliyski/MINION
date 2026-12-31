import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { CircleSlash } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import cssClasses from '../WholePage.scss';

export function NotFound() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return <EmptyPlaceholder icon={CircleSlash} role="main" className={cssClasses.page} message={t('common.not_found')} cta={{ message: t('common.go_home'), action: () => navigate('/') }} />;
}
