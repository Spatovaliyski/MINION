import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import 'i18n';
import { ToastProvider } from 'components/Toaster';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { routes } from 'routes';
import { applyMotion, storedMotion } from 'utils/motion';

// Before anything is drawn, so that nothing moves first.
applyMotion(storedMotion());

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ToastProvider>
      <RouterProvider router={createBrowserRouter(routes)} />
    </ToastProvider>
  </React.StrictMode>,
);
