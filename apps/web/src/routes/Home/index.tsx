import { useOverview } from 'hooks/useLive';
import * as React from 'react';
import { Navigate } from 'react-router';
import { NewProject } from 'routes/NewProject';
import { paths } from 'utils/paths';

/** Leads to the first project, or to setting one up when there is none. */
export function Home() {
  const first = useOverview()?.projects[0];
  // The new project is listed before its team has its accounts, so the setup finishes first.
  const [isFinishing, setFinishing] = React.useState(false);
  return first && !isFinishing ? <Navigate to={paths.lead(first.id)} replace /> : <NewProject isFirst onFinishing={setFinishing} />;
}
