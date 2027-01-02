import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { act } from 'react';
import { useSidebar } from 'hooks/useSidebar';
import { useSidePanel, type Place } from 'hooks/useSidePanel';
import { setViewport } from '../../../testing/viewport.ts';
import { Workspace } from '..';

const navItems = [
  { to: '/', label: 'Lead', icon: <svg />, end: true },
  { to: '/board', label: 'Board', icon: <svg />, badge: '3' },
];

const places: Place[] = [
  { id: 'workstation', label: 'Computer', icon: <svg />, content: <p>accounts</p> },
  { id: 'agents', label: 'Agents', icon: <svg />, content: <p>who works</p> },
];

const setup = (width = 1440, props: Partial<Workspace.Props> = {}) => {
  setViewport(width);
  const element = (
    <Workspace title="Lead" subtitle="demo - Idle" sidebar={<p>projects</p>} places={places} navItems={navItems} {...props}>
      <p>content</p>
    </Workspace>
  );
  const router = createMemoryRouter([
    { path: '/', element },
    { path: '/board', element },
  ]);
  render(<RouterProvider router={router} />);
  return { router };
};

const button = (name: string) => screen.getByRole('button', { name });

/** As the foot of the side bar does: it opens the panel and then is not needed. */
function Opener() {
  const panel = useSidePanel()!;
  return panel.shown === 'agents' ? null : <button onClick={() => panel.open('agents')}>open it</button>;
}

function Size() {
  return <p>{useSidebar()!.isSmall ? 'small' : 'full'}</p>;
}

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Workspace', () => {
  it('should show the side bar, the page with its title and the open column beside a chat', () => {
    setup(1440, { isStream: true });

    expect(screen.getByText('projects')).toBeTruthy();
    expect(screen.getByText('accounts')).toBeTruthy();
    expect(within(screen.getByRole('main')).getByText('content')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Lead');
    // The tabs say where you are, so the page has no title of its own.
    expect(within(screen.getByRole('main')).queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getAllByRole('link', { name: /Board/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'workspace.projects' })).toBeNull();
  });

  it('should give any other page its title, what it is about and what can be done with it', () => {
    setup(1440, { place: 'demo', description: 'Who does the work', actions: <button>Add role</button>, progress: <p>3 done</p> });

    const main = within(screen.getByRole('main'));
    expect(main.getByRole('heading', { level: 1, name: 'Lead' })).toBeTruthy();
    expect(main.getByText('Who does the work')).toBeTruthy();
    expect(main.getByRole('button', { name: 'Add role' })).toBeTruthy();
    expect(screen.getByText('demo')).toBeTruthy();
    expect(screen.getByText('3 done')).toBeTruthy();
    expect(screen.queryByText('accounts')).toBeNull();
  });

  it('should let the page header take all the width only where the page does', () => {
    setup(1440, { isFullWidth: true });

    expect(screen.getByRole('heading', { level: 1 }).closest('.full-width')).toBeTruthy();
  });

  it('should mark the tab of a path that it is also about', async () => {
    const { router } = setup(1440, { navItems: [{ to: '/', label: 'Chat', icon: <svg />, end: true, also: ['/board'] }, ...navItems.slice(1)] });

    await act(() => router.navigate('/board'));

    expect(screen.getByRole('link', { name: 'Chat' }).className).toContain('active');
  });

  it('should remember what was chosen for the chat and for other pages, each by itself', () => {
    setup(1440, { isStream: true });
    fireEvent.click(button('workspace.toggle_panel'));
    expect(screen.queryByText('accounts')).toBeNull();
    expect(window.localStorage.getItem('minion.rail-collapsed')).toBe('true');
    expect(window.localStorage.getItem('minion.rail-collapsed.pages')).toBeNull();
  });

  it('should open the column of another page on request', () => {
    setup();

    fireEvent.click(button('workspace.toggle_panel'));

    expect(screen.getByText('accounts')).toBeTruthy();
    expect(window.localStorage.getItem('minion.rail-collapsed.pages')).toBe('false');
  });

  it('should keep the focus when something in the side bar opens the column and goes', () => {
    setup(1440, { sidebar: <Opener /> });
    button('open it').focus();

    fireEvent.click(button('open it'));

    expect(screen.queryByRole('button', { name: 'open it' })).toBeNull();
    expect(document.activeElement).toBe(button('workspace.toggle_panel'));
  });

  it('should give the focus to the button of the panel after a sheet that something else opened', () => {
    setup(1100, { sidebar: <Opener /> });
    button('open it').focus();
    fireEvent.click(button('open it'));

    fireEvent.click(button('common.close'));

    expect(document.activeElement).toBe(button('workspace.toggle_panel'));
  });

  it('should bring the tab you are on into sight where not all of them fit', async () => {
    const { router } = setup(1100);
    const tabs = screen.getByRole('navigation', { name: 'workspace.sections' });
    // jsdom lays nothing out, so the boxes are given here: the second tab is past the end.
    let scrolled = 0;
    Object.defineProperty(tabs, 'scrollLeft', { get: () => scrolled, set: (next: number) => (scrolled = next) });
    tabs.getBoundingClientRect = () => ({ left: 0, right: 200 }) as DOMRect;
    screen.getByRole('link', { name: /Board/ }).getBoundingClientRect = () => ({ left: 180, right: 260 }) as DOMRect;

    await act(() => router.navigate('/board'));

    expect(scrolled).toBe(60);
  });

  it('should name in full what the top bar may cut short', () => {
    setup(1440, { place: 'a project with a long name', isStream: true, isTitleShown: true, title: 'A long conversation title' });

    expect(screen.getByTitle('a project with a long name')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).title).toBe('A long conversation title');
  });

  it('should make the side bar small and full again with one button that stays, and remember it', () => {
    setup(1440, { sidebar: <Size /> });
    const toggle = button('workspace.shrink_sidebar');
    toggle.focus();

    fireEvent.click(toggle);

    expect(screen.getByText('small')).toBeTruthy();
    expect(window.localStorage.getItem('minion.sidebar-hidden')).toBe('true');
    // The same button in the same place, with the focus still on it.
    expect(button('workspace.open_sidebar')).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(screen.getByText('full')).toBeTruthy();
  });

  it('should have the name, the side bar button, the project, its tabs and the end in one row', async () => {
    vi.stubGlobal('minionDesktop', { openPreview: vi.fn(), onMark: vi.fn(), menu: vi.fn(async () => null), act: vi.fn() });
    setup(1440, { place: 'demo', progress: <p>3 done</p> });
    await act(async () => {});
    // The title row comes first; the page's own header is one too.
    const row = within(screen.getAllByRole('banner')[0]!);

    const parts = [
      row.getByRole('button', { name: 'appMenu.label' }),
      row.getByRole('button', { name: 'workspace.shrink_sidebar' }),
      row.getByText('demo'),
      row.getByRole('navigation', { name: 'workspace.sections' }),
      row.getByText('3 done'),
      row.getByRole('button', { name: 'workspace.toggle_panel' }),
    ];

    parts.slice(1).forEach((part, index) => expect(parts[index]!.compareDocumentPosition(part)).toBe(Node.DOCUMENT_POSITION_FOLLOWING));
  });

  it('should begin with the side bar button on a Mac, where the window buttons come before it', async () => {
    vi.stubGlobal('minionDesktop', { openPreview: vi.fn(), onMark: vi.fn(), menu: vi.fn(async () => null), act: vi.fn() });
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    setup(1440);
    await act(async () => {});

    expect(button('workspace.shrink_sidebar').compareDocumentPosition(button('appMenu.label'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('should show on a phone only the title, which its top bar carries', () => {
    setup(375, { description: 'Who does the work', actions: <button>Add role</button> });

    expect(within(screen.getByRole('banner')).getByRole('heading', { level: 1, name: 'Lead' })).toBeTruthy();
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Add role' })).toBeTruthy();
    expect(screen.queryByText('Who does the work')).toBeNull();
  });

  it('should open the right column as an overlay on a narrow desktop', () => {
    setup(1100);
    expect(screen.queryByText('accounts')).toBeNull();

    fireEvent.click(button('workspace.toggle_panel'));

    expect(within(screen.getByRole('dialog')).getByText('accounts')).toBeTruthy();
    expect(window.localStorage.getItem('minion.rail-collapsed')).toBeNull();
  });

  it('should be one column with a bottom bar on a phone', () => {
    setup(375);

    expect(screen.queryByText('projects')).toBeNull();
    expect(screen.queryByText('accounts')).toBeNull();
    fireEvent.click(button('workspace.projects'));
    expect(within(screen.getByRole('dialog')).getByText('projects')).toBeTruthy();
    fireEvent.click(button('common.close'));
    fireEvent.click(button('workspace.status'));
    expect(within(screen.getByRole('dialog')).getByText('accounts')).toBeTruthy();
  });

  it('should show what was chosen last, also after a reload', () => {
    setup(1440, { isStream: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Agents' }));
    expect(screen.getByText('who works')).toBeTruthy();
    expect(screen.queryByText('accounts')).toBeNull();

    cleanup();
    setup(1440, { isStream: true });
    expect(screen.getByText('who works')).toBeTruthy();
  });

  it('should make the panel as wide as was chosen, whatever it shows, and only where it is a column', () => {
    setup(1440, { isStream: true });
    const column = () => screen.getByRole('complementary', { name: 'workspace.panel' });
    expect(column().style.width).toBe('320px');

    fireEvent.keyDown(screen.getByRole('separator', { name: 'sidePanel.width' }), { key: 'ArrowLeft' });
    fireEvent.click(screen.getByRole('radio', { name: 'Agents' }));
    expect(column().style.width).toBe('340px');

    act(() => setViewport(1000));
    fireEvent.click(button('workspace.toggle_panel'));
    expect(screen.getByText('who works')).toBeTruthy();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('should keep a place that is gone from being chosen', () => {
    window.localStorage.setItem('minion.side-panel', 'terminal');
    setup(1440, { isStream: true });
    expect(screen.getByText('accounts')).toBeTruthy();
  });

  it.each([
    [1440, 0],
    [375, 1],
  ])('should offer an update in the title row only without a side bar, at %i px', async (width, buttons) => {
    const update = { step: 'ready', version: '0.3.0' };
    vi.stubGlobal('minionDesktop', { menu: vi.fn(async () => ({ isRemote: false, startsAtSignIn: null, update })), act: vi.fn(), onUpdate: () => vi.fn() });

    await act(async () => void setup(width));

    expect(screen.queryAllByRole('button', { name: 'appMenu.update_ready' })).toHaveLength(buttons);
  });

  it('should close the overlay after navigating', async () => {
    const { router } = setup(375);
    fireEvent.click(button('workspace.projects'));

    await act(() => router.navigate('/board'));

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should keep the page mounted when the window changes size', () => {
    setup();
    const content = screen.getByText('content');

    act(() => setViewport(375));

    expect(screen.getByText('content')).toBe(content);
  });
});
