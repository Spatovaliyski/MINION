import { act, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ConnectionNotice', () => {
  it('should say on the first start too that the PC is gone', async () => {
    const { daemon } = await openApp('/', { 'GET /api/overview': { seq: 1, epoch: 'e1', projects: [], accounts: [], sessions: [], tasks: [], holds: [], approvals: [], questions: [] } });
    expect(screen.queryByText('connection.offline_banner')).toBeNull();

    daemon.answers['GET /api/auth/me'] = () => new Response('', { status: 502 });
    act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));
    await settle();

    expect(screen.getByText('connection.offline_banner')).toBeTruthy();
  });
});
