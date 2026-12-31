import { createLayout, type LayoutInput } from './layout.ts';

/** Short enough that scrolling and typing stay smooth between two pieces. */
const PIECE_MS = 8;

const runOnPage = (input: LayoutInput, onDone: (positions: Float32Array) => void): (() => void) => {
  const layout = createLayout(input);
  let timer = setTimeout(function piece() {
    const end = performance.now() + PIECE_MS;
    let finished = false;
    while (!finished && performance.now() < end) finished = layout.step(1);
    if (finished) onDone(layout.positions());
    else timer = setTimeout(piece, 0);
  }, 0);
  return () => clearTimeout(timer);
};

/**
 * Works out positions in a worker, or in small pieces on the page where no worker can start.
 * Returns a function that cancels it. One worker per job: a newer graph can then stop the old work at once.
 */
export const startLayout = (input: LayoutInput, onDone: (positions: Float32Array) => void): (() => void) => {
  let worker: Worker;
  try {
    // Vite finds the worker only when this exact expression is written out here. It becomes a file of its own,
    // which `script-src 'self'` allows; a blob would not be.
    worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return runOnPage(input, onDone);
  }
  let cancel = (): void => worker.terminate();
  worker.onmessage = ({ data }: MessageEvent<Float32Array>) => {
    worker.terminate();
    onDone(data);
  };
  worker.onerror = event => {
    event.preventDefault();
    worker.terminate();
    cancel = runOnPage(input, onDone);
  };
  worker.postMessage(input);
  return () => cancel();
};
