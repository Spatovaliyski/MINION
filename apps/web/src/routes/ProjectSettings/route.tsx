import type { RouteObject } from 'react-router';
import { ProjectSettingsPage } from '.';

const route: RouteObject[] = [{ path: '/projects/:projectId/settings', element: <ProjectSettingsPage /> }];

export default route;
