import { fireEvent, render, screen } from '@testing-library/react';
import { PictureViewer } from 'components/PictureViewer';
import * as React from 'react';

const show = (item: Partial<PictureViewer.Item> = {}) => {
  const onClose = vi.fn();
  render(<PictureViewer items={[{ id: 'a', title: 'Picture', sources: ['/one', '/two'], ...item }]} shownId="a" onShow={() => {}} onClose={onClose} />);
  return onClose;
};
const widths = () => screen.getAllByRole('img').map(img => img.getAttribute('width'));

describe('PictureViewer', () => {
  it('should lead to the others with its arrows and those of the keyboard, but move a zoomed one', () => {
    const items = ['a', 'b', 'c'].map(id => ({ id, title: id, sources: [`/${id}`] }));
    function Shown() {
      const [shownId, setShownId] = React.useState<string | null>('a');
      return <PictureViewer items={items} shownId={shownId} onShow={setShownId} onClose={() => setShownId(null)} />;
    }
    render(<Shown />);
    const src = () => screen.getByRole('img').getAttribute('src');
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

    fireEvent.click(screen.getByRole('button', { name: 'common.pictures.next' }));
    expect(src()).toBe('/b');
    press('ArrowRight');
    press('ArrowRight');
    expect(src()).toBe('/a');
    fireEvent.click(screen.getByRole('button', { name: 'common.pictures.previous' }));
    expect(src()).toBe('/c');

    fireEvent.click(screen.getByRole('button', { name: 'common.pictures.zoom_in' }));
    press('ArrowLeft');
    expect(src()).toBe('/c');
  });

  it('should have no arrows for one alone', () => {
    show();
    expect(screen.queryByRole('button', { name: 'common.pictures.next' })).toBeNull();
  });

  it('should zoom into the pressed picture, and out again', () => {
    const onClose = show();
    const [first] = screen.getAllByRole('button', { name: 'common.pictures.zoom_in' });
    first!.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 300 }) as DOMRect;

    fireEvent.click(first!, { clientX: 200, clientY: 100, detail: 1 });
    expect(widths()).toEqual(['800', null]);
    fireEvent.click(screen.getByRole('button', { name: 'common.pictures.zoom_out' }));
    expect(widths()).toEqual([null, null]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('should show one in its own size where that is larger still', () => {
    show({ sources: ['/one'] });
    Object.defineProperty(screen.getByRole('img'), 'naturalWidth', { value: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'common.pictures.zoom_in' }));
    expect(widths()).toEqual(['3000']);
  });

  it('should close on a press beside the pictures, but not on its hint or at the end of a drag', () => {
    const onClose = show({ hint: 'About them' });
    const stage = screen.getByText('About them').parentElement!.parentElement!;
    stage.scrollBy = vi.fn();
    fireEvent.click(screen.getByText('About them'));
    fireEvent.click(screen.getAllByRole('button', { name: 'common.pictures.zoom_in' })[0]!);

    fireEvent(stage, new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }));
    const moveTo = (clientX: number, clientY: number) => fireEvent(stage, Object.defineProperty(new MouseEvent('pointermove', { bubbles: true, buttons: 1, clientX, clientY }), 'pointerType', { value: 'mouse' }));
    moveTo(102, 101);
    expect(stage.scrollBy).not.toHaveBeenCalled();
    moveTo(130, 110);
    expect(stage.scrollBy).toHaveBeenCalledWith(-30, -10);
    fireEvent.click(stage);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(stage);
    fireEvent.click(stage);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
