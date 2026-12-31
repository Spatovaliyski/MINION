import type { RouteObject } from 'react-router';
import { Board } from '.';

const route: RouteObject[] = [{ path: '/projects/:projectId/board', element: <Board /> }];

export default route;
