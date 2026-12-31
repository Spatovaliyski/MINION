import { Connected } from 'layouts/Connected';
import type { RouteObject } from 'react-router';
import { NotFound } from './NotFound';
import { RouteError } from './RouteError';

// Each page folder registers itself with a route.tsx exporting RouteObject[], so adding a
// page doesn't mean editing a shared table. Pages get the live data of the PC; one that has
// to work without a pairing sets `handle: { isPublic: true }`.
const files = import.meta.glob<{ default: RouteObject[] }>('./*/route.tsx', { eager: true });

const pages = Object.values(files).flatMap(file => file.default);
const isPublic = (page: RouteObject) => (page.handle as { isPublic?: boolean } | undefined)?.isPublic === true;

export const routes: RouteObject[] = [
  {
    errorElement: <RouteError />,
    children: [
      ...pages.filter(isPublic),
      { element: <Connected />, children: pages.filter(page => !isPublic(page)) },
      { path: '*', element: <NotFound /> },
    ],
  },
];
