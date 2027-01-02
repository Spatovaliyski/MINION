import type { RouteObject } from 'react-router';
import { LentWorks } from '.';
import { WorkPage } from './components/WorkPage';

const route: RouteObject[] = [
  { path: '/work', element: <LentWorks /> },
  { path: '/work/:machineId/:jobId', element: <WorkPage /> },
];

export default route;
