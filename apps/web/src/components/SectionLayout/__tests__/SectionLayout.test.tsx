import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { SectionLayout } from '..';

const open = (path: string, isJump: boolean) => {
  const items = [
    { to: { hash: '#general' }, label: 'General', isCurrent: false },
    { to: { hash: '#remove' }, label: 'Remove', isCurrent: true },
  ];
  const page = (
    <SectionLayout label="On this page" items={items} isJump={isJump}>
      <h2 id="general">General</h2>
      <h2 id="remove">Remove project</h2>
    </SectionLayout>
  );
  const router = createMemoryRouter([{ path: '/settings', element: page }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
};
const heading = (name: string) => screen.getByRole('heading', { name });
const isMarked = (name: string) => screen.getByRole('link', { name }).hasAttribute('aria-current');

/** jsdom lays nothing out, so the test says where the titles are. The view is from 0 to 600. */
const scroll = (tops: { general: number; remove: number }, isAtEnd = false) => {
  const page = document.body;
  const at = (top: number, bottom = top) => () => ({ top, bottom }) as DOMRect;
  page.getBoundingClientRect = at(0, 600);
  heading('General').getBoundingClientRect = at(tops.general);
  heading('Remove project').getBoundingClientRect = at(tops.remove);
  Object.defineProperties(page, {
    scrollTop: { configurable: true, value: isAtEnd ? 400 : 0 },
    clientHeight: { configurable: true, value: 600 },
    scrollHeight: { configurable: true, value: 1000 },
  });
  fireEvent.scroll(page);
};

describe('SectionLayout', () => {
  it('should list the places, mark the current one and show what is on the page', () => {
    open('/settings', true);

    const list = screen.getByRole('navigation', { name: 'On this page' });
    expect(list.querySelectorAll('a')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Remove' }).getAttribute('aria-current')).toBe('location');
    expect(screen.getByRole('link', { name: 'General' }).hasAttribute('aria-current')).toBe(false);
  });

  it('should bring a place that the address names into view, with the focus', async () => {
    const router = open('/settings#remove', true);
    expect(document.activeElement).toBe(heading('Remove project'));

    await act(() => router.navigate('#general'));
    expect(document.activeElement).toBe(heading('General'));
  });

  it('should mark the place that scrolling brought into view', () => {
    open('/settings', true);

    scroll({ general: -500, remove: 20 });
    expect(isMarked('Remove')).toBe(true);
    expect(isMarked('General')).toBe(false);

    scroll({ general: 100, remove: 700 });
    expect(isMarked('General')).toBe(true);
    expect(isMarked('Remove')).toBe(false);
  });

  it('should mark the last place at the end, unless the chosen one shows there', async () => {
    const router = open('/settings', true);
    scroll({ general: -200, remove: 300 }, true);
    expect(isMarked('Remove')).toBe(true);

    await act(() => router.navigate('#general'));
    scroll({ general: 20, remove: 300 }, true);
    expect(isMarked('General')).toBe(true);
  });

  it('should leave the focus alone where the entries are pages', () => {
    open('/settings#remove', false);

    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('link', { name: 'Remove' }).getAttribute('aria-current')).toBe('page');
  });
});
