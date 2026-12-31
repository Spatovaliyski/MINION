import type { RouteObject } from 'react-router';
import { NewProject } from '.';

const route: RouteObject[] = [{ path: '/projects/new', element: <NewProject /> }];

export default route;
