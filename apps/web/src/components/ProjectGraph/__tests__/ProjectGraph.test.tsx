import type { ProjectGraph as Graph } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { ProjectGraph } from '..';
import { COVERS_MAP, OVER_MAP } from '../overlays';
import { currentView, graphViews, resetGraphViews } from './fakeGraphView';

vi.mock('@orc/graph-view', async () => (await import('./fakeGraphView')).graphViewModule);

const graph: Graph = {
  nodes: [
    { id: 'root', kind: 'root', label: 'demo', description: null, size: 2 },
    { id: 'f', kind: 'feature', label: 'Checkout', description: null, size: 2 },
  ],
  edges: [{ id: 'part:root:f', kind: 'part', source: 'root', target: 'f', weight: 1 }],
  counts: { features: 1, skills: 0, links: 0, files: 2, symbols: 3 },
};

const props = (o: Partial<ProjectGraph.Props> = {}): ProjectGraph.Props => ({
  projectId: 'p1',
  graph,
  label: 'The map',
  selectedId: null,
  highlight: null,
  active: [],
  covered: 'nothing',
  showLabels: true,
  paused: false,
  drift: false,
  onSelect: vi.fn(),
  onStatus: vi.fn(),
  ...o,
});
const strict = (o: Partial<ProjectGraph.Props> = {}) => (
  <React.StrictMode>
    <ProjectGraph {...props(o)} />
  </React.StrictMode>
);
const setHostSize = (width: number, height: number) => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(height);
};
/** What the renderer does for a tap: React hears about the finger first. */
const tap = (id: string | null, x: number, y: number) => {
  fireEvent.pointerUp(screen.getByRole('application'), { clientX: x, clientY: y });
  React.act(() => currentView().options.onSelect!(id));
};

beforeEach(() => resetGraphViews());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectGraph', () => {
  it('should leave one renderer with everything set in Strict Mode, and none after leaving', () => {
    const { unmount } = render(strict({ paused: true, active: ['f'], highlight: ['f'] }));

    expect(screen.getAllByRole('application', { name: 'The map' })).toHaveLength(1);
    expect(graphViews().filter(view => view.dispose.mock.calls.length === 0)).toHaveLength(1);
    expect(currentView().data().nodes).toEqual([{ id: 'f', label: 'Checkout', group: 'feature' }]);
    expect(currentView().setPaused).toHaveBeenLastCalledWith(true);
    expect(currentView().setActive).toHaveBeenLastCalledWith(['f']);
    expect(currentView().setHighlight).toHaveBeenLastCalledWith(['f']);

    unmount();
    expect(graphViews().every(view => view.dispose.mock.calls.length === 1)).toBe(true);
  });

  it('should pass on a new index without replacing the renderer', () => {
    const { rerender } = render(<ProjectGraph {...props()} />);
    rerender(<ProjectGraph {...props({ showLabels: false })} />);
    expect(currentView().setData).toHaveBeenCalledTimes(1);

    rerender(<ProjectGraph {...props({ graph: { ...graph, nodes: [...graph.nodes, { ...graph.nodes[1]!, id: 'g', label: 'Mail' }] } })} />);

    expect(graphViews()).toHaveLength(1);
    expect(currentView().data().nodes.map(node => node.label)).toEqual(['Checkout', 'Mail']);
  });

  it('should bring the places of the last visit back', () => {
    const first = render(<ProjectGraph {...props()} />);
    expect(currentView().options.positions).toBeNull();
    currentView().options.onPositions!({ version: 1, nodes: { f: [10, 20] } });
    first.unmount();

    render(<ProjectGraph {...props()} />);
    expect(currentView().options.positions).toEqual({ version: 1, nodes: { f: [10, 20] } });
  });

  it('should go to a node chosen elsewhere, as soon as it has a place', () => {
    const { rerender } = render(<ProjectGraph {...props()} />);
    const view = currentView();
    view.focusNode.mockReturnValue(false);

    rerender(<ProjectGraph {...props({ selectedId: 'f' })} />);
    expect(view.select).toHaveBeenLastCalledWith('f');
    expect(view.focusNode).toHaveBeenCalledTimes(1);

    view.options.onPositions!({ version: 1, nodes: { f: [0, 0] } });
    expect(view.focusNode).toHaveBeenCalledTimes(2);
    view.options.onPositions!({ version: 1, nodes: { f: [0, 0] } });
    expect(view.focusNode).toHaveBeenCalledTimes(2);
  });

  it('should tell the renderer what lies over the map, and only when that changes', () => {
    const boxes: Record<string, DOMRect> = { title: new DOMRect(110, 60, 200, 40), panel: new DOMRect(700, 60, 500, 900) };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return boxes[this.id] ?? new DOMRect(100, 50, 800, 600);
    });
    const page = (o: Partial<ProjectGraph.Props>, hasPanel: boolean) => (
      <>
        <h2 id="title" {...OVER_MAP} />
        <p id="footer" />
        <ProjectGraph {...props(o)} />
        {hasPanel && <aside id="panel" {...COVERS_MAP} />}
      </>
    );
    const title = { left: 10, top: 10, width: 200, height: 40, solid: false };

    const { rerender } = render(page({}, false));
    expect(currentView().setOverlays.mock.calls).toEqual([[[title]]]);
    rerender(page({ paused: true }, false));
    expect(currentView().setOverlays).toHaveBeenCalledTimes(1);

    // Cut off where the map ends.
    rerender(page({ covered: 'right' }, true));
    expect(currentView().setOverlays).toHaveBeenLastCalledWith([title, { left: 600, top: 10, width: 200, height: 590, solid: true }]);
  });

  it.each([
    ['stay where it is for a node in the open', 100, 0],
    ['move when the panel covers the node', 700, 1],
  ])('should %s', (_, x, moves) => {
    setHostSize(800, 600);
    const onSelect = vi.fn();
    const { rerender } = render(<ProjectGraph {...props({ onSelect })} />);

    tap('f', x, 200);
    expect(onSelect).toHaveBeenCalledWith('f');
    rerender(<ProjectGraph {...props({ onSelect, selectedId: 'f', covered: 'right' })} />);

    expect(currentView().focusNode).toHaveBeenCalledTimes(moves);
  });
});
