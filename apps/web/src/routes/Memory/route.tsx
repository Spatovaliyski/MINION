import type { RouteObject } from 'react-router';
import { MemoryPage } from '.';

const route: RouteObject[] = [{ path: '/projects/:projectId/memory', element: <MemoryPage /> }];

export default route;
