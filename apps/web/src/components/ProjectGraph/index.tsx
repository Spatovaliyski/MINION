import type { Id, ProjectGraph as Graph } from '@orc/contracts';
import { createGraphView, DEFAULT_THEME, type GraphStatus, type GraphView, type Insets } from '@orc/graph-view';
import classnames from 'classnames';
import * as React from 'react';
import { toGraphData } from './graphData';
import { useOverlays } from './hooks/useOverlays';
import { loadPositions, savePositions } from './positions';
import cssClasses from './ProjectGraph.scss';

/** Room for the title above the map and the buttons below it. */
const EDGES: Insets = { top: 72, right: 28, bottom: 64, left: 28 };
/** Keep in sync with SidePanel.scss. */
const PANEL_WIDTH = 320;

// Under a sheet the map itself ends where the sheet begins: on a small screen the renderer
// doesn't keep the whole of a large inset free.
const INSETS: Record<ProjectGraph.Covered, Insets> = {
  nothing: EDGES,
  right: { ...EDGES, right: PANEL_WIDTH + EDGES.right },
  bottom: { ...EDGES, bottom: EDGES.right },
};

/**
 * The project map: features and skills as cells, their links as nerves. A picture for the eye
 * only, so the page offers the same data as a list. It looks the same in both themes.
 *
 * The renderer is not React's: it lives from mount to unmount, and every prop is passed on by an
 * effect of its own. A new `graph` keeps each known node where it is; the others fade in around
 * them. Where the nodes lie is remembered per project on this device.
 */
export function ProjectGraph({ projectId, graph, label, selectedId, highlight, active, covered, showLabels, paused, drift, handle, onSelect, onStatus }: ProjectGraph.Props) {
  const host = React.useRef<HTMLDivElement>(null);
  // State and not a ref, so a replaced renderer gets all props again.
  const [view, setView] = React.useState<GraphView | null>(null);
  const latest = React.useRef({ onSelect, onStatus });
  const pointer = React.useRef({ x: 0, y: 0 });
  /** The node last chosen on the map itself. */
  const tapped = React.useRef<string | null>(null);
  /** A node to go to that has no place yet. */
  const awaited = React.useRef<string | null>(null);

  React.useLayoutEffect(() => {
    latest.current = { onSelect, onStatus };
  });

  React.useEffect(() => {
    const created = createGraphView(host.current!, {
      theme: DEFAULT_THEME,
      ariaLabel: label,
      insets: EDGES,
      positions: loadPositions(projectId),
      onSelect: id => {
        tapped.current = id;
        latest.current.onSelect(id);
      },
      onOpen: id => created.focusNode(id),
      onPositions: positions => {
        savePositions(projectId, positions);
        if (awaited.current !== null) created.focusNode(awaited.current);
        awaited.current = null;
      },
      onStatus: status => latest.current.onStatus(status),
    });
    setView(created);
    return () => {
      setView(null);
      created.dispose();
    };
  }, [projectId, label]);

  React.useEffect(() => view?.setData(toGraphData(graph)), [view, graph]);
  React.useEffect(() => view?.setLabels(showLabels), [view, showLabels]);
  React.useEffect(() => view?.setPaused(paused), [view, paused]);
  React.useEffect(() => view?.setDrift(drift), [view, drift]);
  React.useEffect(() => view?.setHighlight(highlight), [view, highlight]);
  React.useEffect(() => view?.setActive(active), [view, active]);
  React.useEffect(() => {
    // The new size is reported a moment later otherwise, and would stop the movement below.
    view?.resize();
    view?.setInsets(INSETS[covered]);
  }, [view, covered]);
  useOverlays(view, host);

  // After the insets, which decide where the free part of the map is.
  React.useEffect(() => {
    if (!view) return;
    view.select(selectedId);
    const isTapped = tapped.current === selectedId;
    tapped.current = null;
    awaited.current = null;
    if (selectedId === null) return;
    // A tapped node is on screen already. The map only moves when the panel would hide it.
    const { clientWidth, clientHeight } = host.current!;
    const { right, bottom } = INSETS[covered];
    const isHidden = pointer.current.x > clientWidth - right || pointer.current.y > clientHeight - bottom;
    if (isTapped && !isHidden) return;
    if (!view.focusNode(selectedId)) awaited.current = selectedId;
    // Only a selection moves the map, not a panel that changes its place with the window.
  }, [view, selectedId]);

  React.useImperativeHandle(
    handle,
    () => ({
      zoomIn: () => view?.zoomIn(),
      zoomOut: () => view?.zoomOut(),
      fit: () => view?.fit(),
      focus: () => host.current?.querySelector<HTMLElement>('[tabindex]')?.focus(),
    }),
    [view],
  );

  return (
    <div
      ref={host}
      className={classnames(cssClasses.host, covered === 'bottom' && cssClasses['above-sheet'])}
      // Captured, so it is known before the renderer reports the tap.
      onPointerUpCapture={event => {
        const box = event.currentTarget.getBoundingClientRect();
        pointer.current = { x: event.clientX - box.left, y: event.clientY - box.top };
      }}
    />
  );
}

export namespace ProjectGraph {
  /** The side of the map that a panel takes. */
  export type Covered = 'nothing' | 'right' | 'bottom';
  export type Status = GraphStatus;
  export interface Handle {
    zoomIn: () => void;
    zoomOut: () => void;
    fit: () => void;
    /** Puts the keyboard on the map. */
    focus: () => void;
  }
  export interface Props {
    projectId: Id;
    /** Keep the object while nothing in it has changed: a new one is drawn again. */
    graph: Graph;
    /** Names the map for screen readers. */
    label: string;
    selectedId: string | null;
    /** Lights up these nodes and dims the rest. Null: all the same. */
    highlight: readonly string[] | null;
    /** Nodes that somebody works on. Most sparks run along their links. */
    active: readonly string[];
    covered: Covered;
    showLabels: boolean;
    paused: boolean;
    /** Lets the whole map sway a little. */
    drift: boolean;
    handle?: React.Ref<Handle>;
    /** Chosen or cleared on the map, or gone with a new index. Not called for changes of `selectedId`. */
    onSelect: (id: string | null) => void;
    onStatus: (status: Status) => void;
  }
}
