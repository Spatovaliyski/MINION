import type { RouteObject } from 'react-router';
import { TeamMap } from '.';

const route: RouteObject[] = [{ path: '/projects/:projectId/map', element: <TeamMap /> }];

export default route;
