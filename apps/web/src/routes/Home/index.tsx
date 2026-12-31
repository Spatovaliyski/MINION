import { useOverview } from 'hooks/useLive';
import * as React from 'react';
import { Navigate, useLocation } from 'react-router';
import { NewProject } from 'routes/NewProject';
import { hasStarted, paths } from 'utils/paths';

/** Leads to the first project. Without one it leads to the agents first, and then to a project. */
export function Home() {
  const overview = useOverview();
  const { state } = useLocation();
  const first = overview?.projects[0];
  // The new project is listed before its team has its accounts, so the setup finishes first.
  const [isFinishing, setFinishing] = React.useState(false);
  if (first && !isFinishing) return <Navigate to={paths.lead(first.id)} replace />;
  const isReady = overview?.accounts.some(({ enabled, status }) => enabled && status === 'ready');
  if (!isReady && !hasStarted(state) && !isFinishing) return <Navigate to={paths.start} replace />;
  return <NewProject isFirst onFinishing={setFinishing} />;
}
