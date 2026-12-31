import type { PreviewMark } from '@orc/contracts';
import { MAX_PICTURES } from '@orc/contracts';
import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../testing/app';
import { message } from '../../testing/fixtures';
import { pngFile } from '../../testing/pictures';

const SEND = 'POST /api/projects/p1/messages';

/** The desktop app as far as the page sees it. `mark` marks a spot in its preview. */
const desktop = () => {
  let take: ((mark: PreviewMark) => Promise<boolean>) | null = null;
  const bridge = {
    openPreview: vi.fn(async () => {}),
    onMark: (next: (mark: PreviewMark) => Promise<boolean>) => {
      take = next;
      return () => void (take = null);
    },
  };
  vi.stubGlobal('minionDesktop', bridge);
  const mark = async (fields: Partial<PreviewMark> = {}) => {
    const png = btoa(String.fromCharCode(...new Uint8Array(await pngFile().arrayBuffer())));
    let taken = false;
    await act(async () => {
      taken = await take!({ projectId: 'p1', to: 'lead', text: 'Make this blue', picture: png, ...fields });
    });
    await settle();
    return taken;
  };
  return { bridge, mark };
};

const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
const thumbnails = () => screen.queryAllByRole('button', { name: 'common.pictures.remove' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('usePreviewMarks', () => {
  it('should put the mark into the box on screen, and send it only when the owner does', async () => {
    const { mark } = desktop();
    const app = await openApp('/projects/p1', { [SEND]: message() });
    fireEvent.change(input(), { target: { value: 'Already typed' } });

    expect(await mark()).toBe(true);
    expect(input().value).toBe('Already typed\n\nMake this blue');
    expect(thumbnails()).toHaveLength(1);
    expect(app.daemon.changes()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'composer.send' }));
    await settle();
    expect(app.daemon.changes()[0]?.body).toMatchObject({ to: 'lead', body: 'Already typed\n\nMake this blue', pictures: [expect.stringMatching(/^iVBOR/)] });
  });

  it('should open the chat of the role it was opened from, also from another page', async () => {
    const { mark } = desktop();
    const app = await openApp('/settings');

    expect(await mark({ to: 'role:designer' })).toBe(true);
    expect(app.router.state.location.pathname).toBe('/projects/p1/roles/designer');
  });

  it('should refuse a mark for a full box, so that the preview keeps it', async () => {
    const { mark } = desktop();
    const app = await openApp('/projects/p1');
    for (let i = 0; i < MAX_PICTURES; i++) expect(await mark()).toBe(true);
    await act(async () => void (await app.router.navigate('/settings')));

    expect(await mark({ text: 'One too many' })).toBe(false);
    expect(app.router.state.location.pathname).toBe('/projects/p1');
    expect(thumbnails()).toHaveLength(MAX_PICTURES);
    expect(input().value).not.toContain('One too many');
    expect(screen.getByText('common.pictures.problem.count')).toBeTruthy();
  });
});
