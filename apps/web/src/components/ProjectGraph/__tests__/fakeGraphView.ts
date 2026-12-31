// Stands in for the renderer of the project map in tests: jsdom has no canvas. Use it with
// `vi.mock('@orc/graph-view', async () => (await import('<path>/ProjectGraph/__tests__/fakeGraphView')).graphViewModule)`.
import type { GraphData, GraphStatus, GraphView, GraphViewOptions } from '@orc/graph-view';

const DRAWN: GraphStatus = { renderer: 'webgl', layout: 'idle', animating: true, reducedMotion: false };

type FakeView = { [K in keyof GraphView]: ReturnType<typeof vi.fn> } & { options: GraphViewOptions; data: () => GraphData };
let views: FakeView[] = [];
let status = DRAWN;

const createGraphView = (host: HTMLElement, options: GraphViewOptions): GraphView => {
  const surface = document.createElement('div');
  surface.tabIndex = 0;
  surface.setAttribute('role', 'application');
  surface.setAttribute('aria-label', options.ariaLabel);
  host.append(surface);
  const names = ['setData', 'setTheme', 'search', 'setHighlight', 'setActive', 'select', 'zoomIn', 'zoomOut', 'fit', 'panBy', 'setPaused', 'setLabels', 'setDrift', 'setInsets', 'setOverlays', 'resize', 'exportPositions', 'importPositions'] as const;
  const view = {
    ...Object.fromEntries(names.map(name => [name, vi.fn()])),
    focusNode: vi.fn(() => true),
    getStatus: vi.fn(() => status),
    dispose: vi.fn(() => surface.remove()),
    options,
    data: () => view.setData.mock.lastCall![0] as GraphData,
  } as unknown as FakeView;
  views.push(view);
  options.onStatus?.(status);
  return view as unknown as GraphView;
};

export const graphViewModule = { createGraphView, DEFAULT_THEME: {} };

/** Every renderer made since the last reset, disposed or not. */
export const graphViews = () => views;
export const currentView = () => views.at(-1)!;

/** Call in `beforeEach`. `next` is what each new renderer reports about itself. */
export const resetGraphViews = (next: Partial<GraphStatus> = {}) => {
  views = [];
  status = { ...DRAWN, ...next };
  // jsdom lays nothing out, so nothing ever changes its size.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
};
