/** What the map draws. Everything here is plain data, so a page can pass a server answer straight through. */
export interface GraphNode {
  id: string;
  label: string;
  /** Key into `GraphTheme.groups`. Groups also get their own side of the map. */
  group: string;
  /** How important the node is, 0 to 1. Left out: taken from its number of links. */
  weight?: number;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphData {
  /** The project itself, fixed in the middle. Null draws only the nodes. */
  root: { id: string; label: string } | null;
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
}

/** Colours are `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` or `rgba()`. Anything else throws, so a typo is not drawn as black. */
export interface GroupTheme {
  color: string;
  /** Colour of the soft cloud behind the group. Left out: a dark version of `color`. */
  nebula?: string;
  /** Label text. Left out: `labels.text`. */
  label?: string;
}

export interface GraphTheme {
  background: string;
  root: GroupTheme;
  groups: Readonly<Record<string, GroupTheme>>;
  /** For a group that `groups` does not name. */
  fallback: GroupTheme;
  /** Head of a travelling spark. */
  spark: string;
  labels: {
    text: string;
    background: string;
    border: string;
    /** CSS font families, without size or weight. */
    fontFamily: string;
  };
}

/** Where each node lies, as saved by a page between visits. Safe to pass through JSON. */
export interface GraphPositions {
  version: 1;
  nodes: Readonly<Record<string, readonly [number, number]>>;
}

/**
 * `webgl` animates. `static` is a still drawing with pan and zoom, used without a real GPU.
 * `none` means the browser gave no canvas at all: show the list instead.
 */
export type RendererMode = 'webgl' | 'static' | 'none';

export interface GraphStatus {
  renderer: RendererMode;
  /** `running` while positions are being worked out; the previous picture stays until then. */
  layout: 'idle' | 'running';
  /** True while the animation loop runs. False when paused, hidden, off screen, static or on reduced motion. */
  animating: boolean;
  /** The system asks for less motion. The loop stays off, so a page can disable its pause and drift buttons. */
  reducedMotion: boolean;
}

/** Room kept free by `fit`, for example under a title or a button bar. CSS pixels. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Something of the page that lies over the map, such as a title. CSS pixels from the map's top left corner. */
export interface OverlayBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** It hides the map by itself, like a panel. Behind anything else the map fades out. */
  solid: boolean;
}

export interface GraphViewOptions {
  theme: GraphTheme;
  /** Accessible name of the map. The map is a picture: offer the same data as a list too. */
  ariaLabel: string;
  paused?: boolean;
  labels?: boolean;
  drift?: boolean;
  insets?: Partial<Insets>;
  /** Positions from an earlier `exportPositions`. Unknown or damaged entries are ignored. */
  positions?: GraphPositions | null;
  /** `static` forces the still drawing. */
  renderer?: 'auto' | 'static';
  /** A node was clicked, tapped or cleared (null). Not called for `select()`. */
  onSelect?: (id: string | null) => void;
  /** Mouse only; a finger does not hover. */
  onHover?: (id: string | null) => void;
  /** Double click, double tap, or Enter on the selected node. */
  onOpen?: (id: string) => void;
  /** New positions are ready to be saved. Not called when every position was already known. */
  onPositions?: (positions: GraphPositions) => void;
  onStatus?: (status: GraphStatus) => void;
}

export interface GraphView {
  /** Replaces the graph. Nodes whose place is known stay exactly there; new ones are fitted in around them. */
  setData(data: GraphData): void;
  setTheme(theme: GraphTheme): void;
  /** Lights up nodes whose label or id contains every word, dims the rest, and returns their ids. Empty clears. */
  search(query: string): string[];
  /** Same effect for ids found elsewhere, such as a server search. Null clears. */
  setHighlight(ids: readonly string[] | null): void;
  /** Sends the travelling sparks mostly along links of these nodes, so motion can show real activity. */
  setActive(ids: readonly string[]): void;
  select(id: string | null): void;
  /** Moves the camera to a node. Returns false when it is not on the map. */
  focusNode(id: string): boolean;
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  /** Moves the picture by CSS pixels. */
  panBy(dx: number, dy: number): void;
  setPaused(paused: boolean): void;
  setLabels(visible: boolean): void;
  setDrift(on: boolean): void;
  setInsets(insets: Partial<Insets>): void;
  /** Keeps labels away from these boxes and lets the map fade out behind them, so what stands there stays readable. */
  setOverlays(overlays: readonly OverlayBox[]): void;
  /** Only needed where ResizeObserver cannot see the change. */
  resize(): void;
  exportPositions(): GraphPositions;
  /** Moves known nodes to saved places and works out the rest. */
  importPositions(positions: GraphPositions): void;
  getStatus(): GraphStatus;
  dispose(): void;
}
