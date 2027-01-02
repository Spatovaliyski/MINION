import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setViewport } from '../../../../../testing/viewport.ts';
import { WidthHandle } from '..';

const show = (isSidebarSmall = false) => render(<WidthHandle isSidebarSmall={isSidebarSmall} />).container;
const handle = () => screen.getByRole('separator', { name: 'sidePanel.width' });
const valueOf = (name: 'now' | 'min' | 'max') => Number(handle().getAttribute(`aria-value${name}`));
const drag = (from: number, ...to: number[]) => {
  fireEvent.pointerDown(handle(), { button: 0, clientX: from });
  for (const clientX of to) fireEvent.pointerMove(handle(), { clientX });
};

beforeEach(() => {
  setViewport(1440);
  // jsdom has none.
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => window.localStorage.clear());

describe('WidthHandle', () => {
  it('should follow the pointer and remember the width over a reload', () => {
    const panel = show();
    expect(panel.style.width).toBe('320px');

    drag(1100, 1050, 1000);
    expect(panel.style.width).toBe('420px');
    fireEvent.pointerUp(handle());
    fireEvent.pointerMove(handle(), { clientX: 700 });
    expect(valueOf('now')).toBe(420);

    cleanup();
    expect(show().style.width).toBe('420px');
  });

  it('should stop where the panel or the page would be too narrow', () => {
    show();
    drag(1100, 0);
    expect(valueOf('now')).toBe(1440 - 248 - 10 - 400);
    fireEvent.pointerMove(handle(), { clientX: 1439 });
    expect(valueOf('now')).toBe(valueOf('min'));
  });

  it('should show less in a smaller window, and the chosen width again in a larger one', () => {
    show();
    fireEvent.keyDown(handle(), { key: 'End' });
    const chosen = valueOf('now');

    act(() => setViewport(1280));
    expect(valueOf('now')).toBe(chosen - 160);
    expect(valueOf('max')).toBe(chosen - 160);

    act(() => setViewport(1440));
    expect(valueOf('now')).toBe(chosen);
  });

  it('should give the panel the room of a small side bar', () => {
    show(true);
    expect(valueOf('max')).toBe(1440 - 60 - 10 - 400);
  });

  it('should change with the keyboard, within its limits', () => {
    show();
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
    expect(valueOf('now')).toBe(340);
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(valueOf('now')).toBe(320);
    fireEvent.keyDown(handle(), { key: 'Home' });
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(valueOf('now')).toBe(valueOf('min'));
  });

  it('should go back to the usual width on a double click, also after a reload', () => {
    show();
    fireEvent.keyDown(handle(), { key: 'End' });
    drag(900);
    fireEvent.pointerUp(handle());
    fireEvent.doubleClick(handle());
    expect(valueOf('now')).toBe(320);
    cleanup();
    show();
    expect(valueOf('now')).toBe(320);
  });

  it('should drop a drag that was taken away, and a stored width that is none', () => {
    window.localStorage.setItem('minion.side-panel-width', 'wide');
    show();
    drag(1100, 1000);
    fireEvent.pointerCancel(handle());
    expect(valueOf('now')).toBe(320);
  });
});
