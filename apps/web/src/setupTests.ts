// Global test doubles: translations answer with their key, and the two browser features
// jsdom lacks are filled in.
import { installDialog } from './testing/dialog.ts';
import { resetViewport } from './testing/viewport.ts';

vi.mock('react-i18next', async () => {
  const actual = await vi.importActual<typeof import('react-i18next')>('react-i18next');
  // One stable function, like the real one, so effects that depend on `t` don't loop.
  const t = (key: string) => key;
  return { ...actual, useTranslation: () => ({ t }) };
});

installDialog();

beforeEach(() => {
  resetViewport();
  window.localStorage.clear();
});
