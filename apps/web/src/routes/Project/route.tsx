import type { RouteObject } from 'react-router';
import { Project } from '.';

// One element for all, so moving between the sessions of a project keeps the frame mounted.
const route: RouteObject[] = [
  {
    path: '/projects/:projectId',
    children: [
      { index: true, element: <Project /> },
      { path: 'sessions/:sessionId', element: <Project /> },
      { path: 'roles/:role', element: <Project /> },
    ],
  },
];

export default route;
