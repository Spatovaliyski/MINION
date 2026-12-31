import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { Menu } from '..';

const setup = () => {
  const items = [
    { id: 'rename', label: 'Rename', onSelect: vi.fn() },
    { id: 'pause', label: 'Pause', onSelect: vi.fn(), disabled: true },
    { id: 'remove', label: 'Remove', onSelect: vi.fn() },
  ];
  render(
    <>
      <Menu label="Actions" items={items} />
      <button>outside</button>
    </>,
  );
  const trigger = screen.getByRole('button', { name: 'Actions' });
  return { items, trigger };
};

const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const focused = () => document.activeElement!.textContent;

describe('Menu', () => {
  it('should open on the first item and move with the keys, skipping disabled ones', () => {
    const { trigger } = setup();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(focused()).toBe('Rename');
    press('ArrowDown');
    expect(focused()).toBe('Remove');
    press('ArrowDown');
    expect(focused()).toBe('Rename');
    press('End');
    expect(focused()).toBe('Remove');
    press('Home');
    expect(focused()).toBe('Rename');
    press('ArrowUp');
    expect(focused()).toBe('Remove');
  });

  it('should open on the last item with ArrowUp', () => {
    const { trigger } = setup();

    trigger.focus();
    press('ArrowUp');

    expect(focused()).toBe('Remove');
  });

  it('should run the chosen item, close and return focus', () => {
    const { items, trigger } = setup();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));

    expect(items[2]!.onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('should close on Escape without letting it reach a surrounding dialog', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);

    const notCancelled = press('Escape');

    expect(notCancelled).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('should say what is on, tell that it opens and reach a setting by key', () => {
    const onOpen = vi.fn();
    render(<Menu label="View" onOpen={onOpen} items={[{ id: 'wrap', label: 'Wrap lines', checked: true, onSelect: vi.fn() }]} />);

    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('menuitemcheckbox', { name: 'Wrap lines' }).getAttribute('aria-checked')).toBe('true');
    expect(focused()).toBe('Wrap lines');
  });

  it('should open where its area is clicked with the right button, and close when that scrolls', () => {
    function Row() {
      const row = React.useRef<HTMLDivElement>(null);
      return (
        <div data-testid="scroller">
          <div ref={row}>
            <span>name</span>
            <Menu label="Row" contextRef={row} items={[{ id: 'remove', label: 'Remove', onSelect: vi.fn() }]} />
          </div>
        </div>
      );
    }
    render(<Row />);

    const isLeftToBrowser = fireEvent.contextMenu(screen.getByText('name'), { clientX: 40, clientY: 100 });

    expect(isLeftToBrowser).toBe(false);
    expect(focused()).toBe('Remove');
    expect(screen.getByRole('menu').style.top).toBe('104px');

    fireEvent.contextMenu(screen.getByText('name'), { clientX: 60, clientY: 110 });
    expect(screen.getByRole('menu').style.top).toBe('114px');

    fireEvent.scroll(screen.getByTestId('scroller'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('should open a second list from an item, by key and by click, and come back out of it', () => {
    const onSelect = vi.fn();
    const more = [
      { id: 'a', label: 'Opus 5.5', chosen: false, onSelect },
      { id: 'b', label: 'Opus 5', chosen: true, onSelect: vi.fn() },
    ];
    render(<Menu label="Model" items={[{ id: 'new', label: 'Opus 5.6', chosen: false, onSelect: vi.fn() }, { id: 'more', label: 'Older', items: more }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Model' }));
    const way = screen.getByRole('menuitem', { name: /Older/ });
    // Says what is chosen in there.
    expect(way.textContent).toBe('OlderOpus 5');

    press('ArrowDown');
    press('ArrowRight');
    expect(screen.getByRole('menu', { name: 'Older' })).toBeTruthy();
    expect(focused()).toBe('Opus 5.5');
    press('ArrowUp');
    expect(focused()).toBe('Opus 5');

    // One step back, not all the way.
    press('Escape');
    expect(screen.queryByRole('menu', { name: 'Older' })).toBeNull();
    expect(document.activeElement).toBe(way);
    expect(way.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(way);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Opus 5.5' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('should close on a press outside', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);

    fireEvent.pointerDown(screen.getByText('outside'));

    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('should stay at its button while the page around it scrolls, and close once that is out of sight', () => {
    render(
      <div data-testid="scroller">
        <Menu label="Row" items={[{ id: 'archive', label: 'Archive', onSelect: vi.fn() }]} />
      </div>,
    );
    const scroller = screen.getByTestId('scroller');
    const trigger = screen.getByRole('button', { name: 'Row' });
    const scrollTo = (top: number) => {
      trigger.getBoundingClientRect = () => new DOMRect(20, top, 28, 28);
      fireEvent.scroll(scroller);
    };
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 200, 300);
    fireEvent.click(trigger);

    scrollTo(100);
    expect(screen.getByRole('menu').style.top).toBe('132px');

    scrollTo(-40);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
