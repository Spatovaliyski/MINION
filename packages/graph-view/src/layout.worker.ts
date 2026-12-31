import { createLayout, type LayoutInput } from './layout.ts';

// The package is type checked with the page's types too, where `self` is a window.
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data }: MessageEvent<LayoutInput>) => {
  const layout = createLayout(data);
  while (!layout.step(300));
  const positions = layout.positions();
  scope.postMessage(positions, [positions.buffer]);
};
