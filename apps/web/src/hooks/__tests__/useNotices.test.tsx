import { act, fireEvent, screen } from '@testing-library/react';
import { SETTLE_MS } from 'utils/noticeQueue';
import { AWAY_MS } from '../useNotices';
import { openApp, settle } from '../../testing/app';
import { account, event, overview, question } from '../../testing/fixtures';
import { installDesktop, installNotification } from '../../testing/notifications';

const ASKED = event(11, 'question.created', { question: question({ taskIds: [] }) });

const look = (isLooking: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(isLooking);
// The queue's time starts once the page has taken in the event, which on a busy PC can take longer than any margin.
const wait = async () => {
  await settle();
  await settle(SETTLE_MS + 100);
};

beforeEach(() => {
  window.localStorage.setItem('minion.notices', 'on');
  look(false);
  // jsdom has none.
  vi.spyOn(window, 'focus').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useNotices', () => {
  it('should tell of a new question once, and open the list when pressed', async () => {
    const { shown } = installNotification();
    const app = await openApp('/settings');

    act(() => app.daemon.sendEvents(ASKED));
    await wait();
    expect(shown.map(({ title, options }) => [title, options.body])).toEqual([['notices.title.question', 'demo']]);

    act(() => shown[0]!.onclick!());
    await settle();
    expect(app.router.state.location.pathname).toBe('/projects/p1');
    expect(app.router.state.location.search).toBe('');
    expect(screen.getByRole('dialog', { name: 'needs.title' })).toBeTruthy();

    app.unmount();
    await openApp('/projects/p1', { 'GET /api/overview': overview({ questions: [question({ taskIds: [] })] }) });
    await wait();
    expect(shown).toHaveLength(1);
  });

  it('should stay quiet while the owner looks at the app', async () => {
    look(true);
    const { shown } = installNotification();
    const app = await openApp('/settings');

    act(() => app.daemon.sendEvents(ASKED));
    await settle();
    look(false);
    await wait();

    expect(shown).toEqual([]);
  });

  it('should tell of it where the window is in front and nobody has touched it for a while', async () => {
    look(true);
    const { shown } = installNotification();
    const app = await openApp('/settings');
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + AWAY_MS);

    fireEvent.keyDown(document.body);
    clock.mockReturnValue(now + 2 * AWAY_MS - 1);
    act(() => app.daemon.sendEvents(ASKED));
    await wait();
    expect(shown).toEqual([]);

    clock.mockReturnValue(now + 3 * AWAY_MS);
    act(() => app.daemon.sendEvents(event(12, 'question.created', { question: question({ id: 'q2', taskIds: [] }) })));
    await wait();
    expect(shown).toHaveLength(1);
  });

  it('should tell of a signed-out account to an owner who is not on the accounts page', async () => {
    look(true);
    const { shown } = installNotification();
    const app = await openApp('/settings', { 'GET /api/overview': overview({ accounts: [account()] }) });

    act(() => app.daemon.sendEvents(event(11, 'account.updated', { account: account({ status: 'expired' }) })));
    await wait();

    expect(shown.map(({ title }) => title)).toEqual(['notices.title.account']);
  });

  it('should not tell of an account that the owner sees on the accounts page', async () => {
    look(true);
    const { shown } = installNotification();
    const app = await openApp('/settings/accounts', { 'GET /api/overview': overview({ accounts: [account()] }) });

    act(() => app.daemon.sendEvents(event(11, 'account.updated', { account: account({ status: 'expired' }) })));
    await wait();

    expect(shown).toEqual([]);
  });

  it('should go through the desktop app where there is one', async () => {
    window.localStorage.removeItem('minion.notices');
    const { notify, press } = installDesktop();
    const app = await openApp('/settings');

    act(() => app.daemon.sendEvents(ASKED));
    await wait();
    expect(notify).toHaveBeenCalledWith({ title: 'notices.title.question', body: 'demo', tag: 'question:q1', to: '/projects/p1?needs=1' });

    act(() => press('/settings/accounts'));
    await settle();
    expect(app.router.state.location.pathname).toBe('/settings/accounts');
  });
});
