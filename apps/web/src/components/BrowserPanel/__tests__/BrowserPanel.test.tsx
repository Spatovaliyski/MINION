import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { overview, project, snapshot } from '../../../testing/fixtures';

const placePreview = vi.fn(async (_place: object | null) => {});
const openPreview = vi.fn(async () => {});
let isCovered = false;

const open = async (bridge: object, address = '/projects/p1') => {
  vi.stubGlobal('minionDesktop', { openPreview, onMark: vi.fn(), ...bridge });
  await openApp(address, { 'GET /api/overview': overview({ projects: [project()] }), 'GET /api/projects/p1/snapshot': snapshot() });
};
const mark = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'composer.mark_spot' }));
  await settle();
};
const check = () => act(() => new Promise(resolve => setTimeout(resolve, 150)));

beforeEach(() => {
  isCovered = false;
  vi.clearAllMocks();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(900, 50, 400, 600));
  document.elementFromPoint = () => (isCovered ? document.body : document.querySelector('div.place'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'elementFromPoint');
  window.localStorage.clear();
});

describe('BrowserPanel', () => {
  it('should lie in its tab, give way to what opens over it, and go with the tab', async () => {
    await open({ placePreview });
    await mark();
    expect(openPreview).not.toHaveBeenCalled();
    expect(placePreview).toHaveBeenLastCalledWith({ projectId: 'p1', to: 'lead', x: 900, y: 50, width: 400, height: 600 });
    await check();
    expect(placePreview).toHaveBeenCalledTimes(1);

    isCovered = true;
    await check();
    expect(placePreview).toHaveBeenLastCalledWith(null);
    isCovered = false;
    await check();
    expect(placePreview).toHaveBeenCalledTimes(3);

    fireEvent.click(within(screen.getByRole('complementary', { name: 'workspace.panel' })).getByRole('button', { name: 'sidePanel.close' }));
    await settle();
    expect(placePreview).toHaveBeenLastCalledWith(null);
  });

  it('should not exist in an older desktop app, which opens its window', async () => {
    await open({});
    await mark();
    expect(openPreview).toHaveBeenCalledWith('p1', 'lead');
    expect(screen.queryByText('sidePanel.browser')).toBeNull();
  });
});
