import { AppMenu } from 'components/AppMenu';
import { BrandMark } from 'components/BrandMark';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Shortcuts } from 'components/Shortcuts';
import { Spinner } from 'components/ui/Spinner';
import { DraftsProvider } from 'hooks/useDraft';
import { EnvironmentProvider } from 'hooks/useEnvironment';
import { useFileDropGuard } from 'hooks/useFileDropGuard';
import { LiveProvider, useConnection, useOverview } from 'hooks/useLive';
import { MachinesProvider } from 'hooks/useMachines';
import { useNotices } from 'hooks/useNotices';
import { usePreviewMarks } from 'hooks/usePreviewMarks';
import { SystemProvider } from 'hooks/useSystem';
import { useUpdateChecks } from 'hooks/useUpdateChecks';
import { CircleX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet } from 'react-router';
import { paths } from 'utils/paths';
import cssClasses from './Connected.scss';

/** Pages render only once there is an overview, so none of them has to handle its absence. */
function Gate() {
  const { t } = useTranslation();
  const { connection, reconnect } = useConnection();
  const overview = useOverview();
  usePreviewMarks();
  useNotices();
  useUpdateChecks();

  // Also hides what was on screen when this device is unpaired.
  if (connection === 'unauthorized') return <Navigate to={paths.pair} replace />;
  if (overview) {
    return (
      <Shortcuts>
        <Outlet />
      </Shortcuts>
    );
  }
  return (
    <div className={cssClasses.full}>
      <AppMenu isInCorner>
        <BrandMark size="sm" />
      </AppMenu>
      {connection === 'offline' ? (
        <EmptyPlaceholder icon={CircleX} isProblem message={t('connection.first_load_failed')} cta={{ message: t('connection.try_again'), action: reconnect }} />
      ) : (
        <Spinner label={t('common.loading')} />
      )}
    </div>
  );
}

/** Parent route of every page that needs the PC. Its providers survive moving between pages. */
export function Connected() {
  useFileDropGuard();

  return (
    <LiveProvider>
      <SystemProvider>
        <EnvironmentProvider>
          <MachinesProvider>
            <DraftsProvider>
              <Gate />
            </DraftsProvider>
          </MachinesProvider>
        </EnvironmentProvider>
      </SystemProvider>
    </LiveProvider>
  );
}
