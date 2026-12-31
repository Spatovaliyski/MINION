import { act, fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { Dialog } from '..';

function Harness() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>open</button>
      <Dialog open={open} title="Remove account" onClose={() => setOpen(false)}>
        body
      </Dialog>
    </>
  );
}

const open = () => {
  render(<Harness />);
  const trigger = screen.getByText('open');
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger };
};

describe('Dialog', () => {
  it('should be named by its title', () => {
    open();

    expect(screen.getByRole('dialog', { name: 'Remove account' })).toBeTruthy();
  });

  it.each([
    ['the close button', () => fireEvent.click(screen.getByRole('button', { name: 'common.close' }))],
    ['Escape', () => fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))],
    ['the backdrop', () => fireEvent.click(screen.getByRole('dialog'))],
  ])('should close by %s and give focus back', (_, dismiss) => {
    const { trigger } = open();

    dismiss();

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('should stay open on a click inside', () => {
    open();

    fireEvent.click(screen.getByText('body'));

    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('Dialog in a browser that animates', () => {
  const leaving: (() => void)[] = [];

  beforeEach(() => {
    HTMLDialogElement.prototype.getAnimations = function getAnimations(this: HTMLDialogElement) {
      const finished = new Promise<void>(resolve => {
        leaving.push(() => resolve());
      });
      return [{ finished, effect: { target: this }, currentTime: 0 } as unknown as Animation];
    };
  });

  afterEach(() => {
    leaving.length = 0;
    delete (HTMLDialogElement.prototype as { getAnimations?: unknown }).getAnimations;
  });

  it('should keep what it showed until it has left', async () => {
    const onExited = vi.fn();
    const view = render(
      <Dialog open title="Remove account" onClose={() => {}} onExited={onExited}>
        body
      </Dialog>,
    );

    view.rerender(
      <Dialog open={false} title="" onClose={() => {}} onExited={onExited}>
        {null}
      </Dialog>,
    );

    const dialog = view.container.querySelector('dialog')!;
    expect(dialog.open).toBe(false);
    expect(dialog.textContent).toContain('Remove accountbody');
    await act(async () => leaving.forEach(end => end()));

    expect(view.container.querySelector('dialog')).toBeNull();
    expect(onExited).toHaveBeenCalledOnce();
  });

  it('should carry on the way in of the dialog it replaces', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const sought: unknown[] = [];
    HTMLDialogElement.prototype.getAnimations = function getAnimations(this: HTMLDialogElement) {
      return [
        {
          effect: { target: this },
          set currentTime(value: number) {
            sought.push(value);
          },
        } as unknown as Animation,
      ];
    };
    const view = render(<Dialog key="loading" open title="Loading" onClose={() => {}} />);

    vi.spyOn(performance, 'now').mockReturnValue(1040);
    view.rerender(<Dialog key="loaded" open title="Loaded" onClose={() => {}} />);

    expect(sought).toEqual([40]);
    vi.restoreAllMocks();
  });
});
