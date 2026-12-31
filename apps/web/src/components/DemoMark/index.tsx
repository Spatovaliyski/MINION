import { Badge } from 'components/ui/Badge';
import { useEnvironment } from 'hooks/useEnvironment';
import { useTranslation } from 'react-i18next';

/** So that simulated agents and sample data are never taken for real work. */
export function DemoMark() {
  const { t } = useTranslation();
  const { isDemo } = useEnvironment();
  if (!isDemo) return null;
  return (
    <Badge tone="warn" title={t('accounts.demo_note')}>
      {t('accounts.demo')}
    </Badge>
  );
}
