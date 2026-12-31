import type { RouteObject } from 'react-router';
import { BrainPage } from '.';

const route: RouteObject[] = [{ path: '/projects/:projectId/brain', element: <BrainPage /> }];

export default route;
