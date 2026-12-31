import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';

const CODE = 'abcdefghijklmnop1234';
const paired = { device: { id: 'd1', name: 'x', kind: 'remote', createdAt: 1, lastSeenAt: 1, revokedAt: null } };
const exchanges = (daemon: Awaited<ReturnType<typeof openApp>>['daemon']) => daemon.changes().filter(({ call }) => call === 'POST /api/auth/exchange');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Pair', () => {
  it('should swap the code for the cookie and open the app', async () => {
    const { daemon, router } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': paired });

    expect(exchanges(daemon)).toMatchObject([{ body: { code: CODE } }]);
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('should clear the address before the answer arrives', async () => {
    const { router } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': () => new Promise(() => {}) });

    expect(screen.getByText('pair.working')).toBeTruthy();
    expect(router.state.location.hash).toBe('');
  });

  it.each([
    ['expired', 'pair.expired'],
    ['too_many_requests', 'pair.too_many'],
    ['internal', 'pair.failed'],
  ] as const)('should explain %s and how to get another code', async (code, message) => {
    const { daemon } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': failWith(code) });

    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByText('pair.how_phone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'pair.retry' })).toBeNull();
    expect(exchanges(daemon)).toHaveLength(1);
  });

  it('should keep the code to try again when the PC was unreachable', async () => {
    const { daemon, router } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': () => new Response('', { status: 502 }) });

    daemon.answers['POST /api/auth/exchange'] = paired;
    fireEvent.click(screen.getByRole('button', { name: 'pair.retry' }));
    await settle();

    expect(exchanges(daemon).map(({ body }) => (body as { code: string }).code)).toEqual([CODE, CODE]);
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('should talk about the typed code over the home network, and send the same one again', async () => {
    vi.stubGlobal('location', { ...window.location, protocol: 'https:', port: '4337', href: window.location.href, origin: window.location.origin });
    const { daemon } = await openApp('/pair', { 'POST /api/auth/exchange': failWith('expired') });
    const type = async () => {
      fireEvent.change(screen.getByLabelText('homeNetwork.pair.code'), { target: { value: 'abcd 2345' } });
      fireEvent.click(screen.getByRole('button', { name: 'homeNetwork.pair.submit' }));
      await settle();
    };

    await type();
    expect(screen.getByRole('alert').textContent).toBe('homeNetwork.pair.wrong');
    await type();

    expect(exchanges(daemon).map(({ body }) => (body as { code: string }).code)).toEqual(['ABCD-2345', 'ABCD-2345']);
  });

  it('should use a second link opened in the same tab', async () => {
    const { daemon, router } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': failWith('expired') });

    await act(() => router.navigate(`/pair#code=${CODE}5`));
    await settle();

    expect(exchanges(daemon)).toHaveLength(2);
  });

  it('should send nothing without a code', async () => {
    const { daemon } = await openApp('/pair');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(daemon.calls).toEqual([]);
  });
});

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Mobile/15E148 Safari/604.1';
const bodies = (daemon: Awaited<ReturnType<typeof openApp>>['daemon']) => exchanges(daemon).map(({ body }) => body);
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};

describe('Pair on a phone', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should ask for the name, prefilled, before using the code', async () => {
    const { daemon, router } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': paired });
    expect(exchanges(daemon)).toEqual([]);
    expect(router.state.location.hash).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('pair.name').value).toBe('iPhone');
    expect(screen.getByText('phone.home.iphone')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('pair.name'), { target: { value: ' Kitchen phone ' } });
    await press('pair.submit');

    expect(bodies(daemon)).toEqual([{ code: CODE, name: 'Kitchen phone' }]);
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('should explain a used code and ask again for a new one', async () => {
    const { router } = await openApp(`/pair#code=${CODE}`, { 'POST /api/auth/exchange': failWith('expired') });
    await press('pair.submit');
    expect(screen.getByRole('alert').textContent).toBe('pair.expired');
    expect(screen.queryByRole('button', { name: 'pair.submit' })).toBeNull();

    await act(() => router.navigate(`/pair#code=${CODE}5`));
    await settle();

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'pair.submit' })).toBeTruthy();
  });

  it('should take a pasted link in the home screen app', async () => {
    window.matchMedia = (query: string) =>
      ({ matches: query === '(display-mode: standalone)', addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    const { daemon } = await openApp('/pair', { 'POST /api/auth/exchange': paired });
    const paste = async (value: string) => {
      fireEvent.change(screen.getByLabelText('pair.link'), { target: { value } });
      await press('pair.link_use');
    };

    await paste('hello');
    expect(screen.getByText('pair.link_invalid')).toBeTruthy();
    await paste(`https://pc.example.ts.net/pair#code=${CODE}`);
    await press('pair.submit');

    expect(bodies(daemon)).toEqual([{ code: CODE, name: 'iPhone' }]);
  });
});
