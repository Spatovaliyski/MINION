import { Skeleton } from 'components/ui/Skeleton';
import { useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { AppFrame } from 'layouts/AppFrame';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { NewProject } from 'routes/NewProject';
import { worksForOthers } from 'utils/lentWork';
import { hasStarted, paths } from 'utils/paths';

/**
 * Leads to the first project. Without one, a computer that works for others shows that work. Any other is led to the agents first, and
 * then to a project.
 */
export function Home() {
  const { t } = useTranslation();
  const overview = useOverview();
  const { state } = useLocation();
  const first = overview?.projects[0];
  // The new project is listed before its team has its accounts, so the setup finishes first.
  const [isFinishing, setFinishing] = React.useState(false);
  const { machines, isLoaded } = useMachines();
  // Once: what is being filled in here must not go because another computer was linked meanwhile.
  const [isHelper, setIsHelper] = React.useState<boolean | null>(null);
  if (isHelper === null && isLoaded) setIsHelper(worksForOthers(machines));
  if (first && !isFinishing) return <Navigate to={paths.lead(first.id)} replace />;
  if (isHelper === null) {
    return (
      <AppFrame title={t('common.app_name')} hasOwnHeading>
        <Skeleton shape="block" />
      </AppFrame>
    );
  }
  if (isHelper) return <Navigate to={paths.work} replace />;
  const isReady = overview?.accounts.some(({ enabled, status }) => enabled && status === 'ready');
  if (!isReady && !hasStarted(state) && !isFinishing) return <Navigate to={paths.start} replace />;
  return <NewProject isFirst onFinishing={setFinishing} />;
}
