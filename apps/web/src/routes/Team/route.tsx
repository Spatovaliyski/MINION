import type { RouteObject } from 'react-router';
import { TeamPage } from '.';

const route: RouteObject[] = [{ path: '/projects/:projectId/team', element: <TeamPage /> }];

export default route;
