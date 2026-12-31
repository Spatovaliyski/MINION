import { act, render } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { routes } from 'routes';
import { installDaemon, unreadAnswers, type Answers } from './daemon';

const pause = (ms: number) => act(() => new Promise(done => setTimeout(done, ms)));
/** For an answer that nobody ever reads. */
const MAX_PAUSES = 500;

/**
 * Lets requests, effects and the next frame finish. A fixed time alone is too short on a busy PC,
 * so it goes on until every answer has been read, also those to requests that followed from one.
 */
export const settle = async (ms = 40) => {
  await pause(ms);
  // Twice, because what was read last can lead to another request.
  for (let i = 0, quiet = 0; i < MAX_PAUSES && quiet < 2; i++) {
    quiet = unreadAnswers() > 0 ? 0 : quiet + 1;
    await pause(5);
  }
};

/** The whole app at an address, connected to a stand-in daemon. */
export const openApp = async (path: string, answers: Answers = {}, { online = true } = {}) => {
  const daemon = installDaemon(answers);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>,
  );
  await settle();
  if (online && daemon.sockets().length > 0) act(() => daemon.goOnline());
  await settle();
  return { ...view, daemon, router };
};
