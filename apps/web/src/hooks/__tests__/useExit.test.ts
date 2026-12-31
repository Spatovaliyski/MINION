import { act, renderHook } from '@testing-library/react';
import { useExit } from '../useExit';

/** An element with one transition that ends when the test says so, or with none. */
const element = (isAnimated: boolean) => {
  let end = () => {};
  const finished = new Promise<void>(resolve => {
    end = () => resolve();
  });
  const node = document.createElement('div');
  if (isAnimated) node.getAnimations = () => [{ finished } as unknown as Animation];
  return { ref: { current: node }, end: () => act(async () => end()) };
};

const setup = (isAnimated: boolean) => {
  const { ref, end } = element(isAnimated);
  const onExited = vi.fn();
  const view = renderHook((isLeaving: boolean) => useExit(ref, isLeaving, onExited), { initialProps: false });
  return { ...view, end, onExited };
};

describe('useExit', () => {
  it('should say nothing while it stays', () => {
    const { onExited } = setup(false);

    expect(onExited).not.toHaveBeenCalled();
  });

  it('should be gone at once where nothing animates', () => {
    const { rerender, onExited } = setup(false);

    rerender(true);

    expect(onExited).toHaveBeenCalledOnce();
  });

  it('should be gone when the way out is over', async () => {
    const { rerender, onExited, end } = setup(true);

    rerender(true);
    expect(onExited).not.toHaveBeenCalled();
    await end();

    expect(onExited).toHaveBeenCalledOnce();
  });

  it('should say nothing when it comes back before that', async () => {
    const { rerender, onExited, end } = setup(true);

    rerender(true);
    rerender(false);
    await end();

    expect(onExited).not.toHaveBeenCalled();
  });
});
