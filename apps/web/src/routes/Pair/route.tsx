import type { RouteObject } from 'react-router';
import { Pair } from '.';

const route: RouteObject[] = [{ path: '/pair', element: <Pair />, handle: { isPublic: true } }];

export default route;
