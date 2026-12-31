import { boundsOf, fitCamera, interpolateCamera, panCamera, toScreen, zoomAt, type Camera, type Size } from './camera.ts';
import { createGestures, wheelFactor, type PointerKind } from './gestures.ts';
import { matchNodes, prepareGraph, type PreparedGraph } from './graph.ts';
import { createLabelLayer, type LabelLayer } from './labelLayer.ts';
import { isPlace, layoutInput } from './layout.ts';
import { startLayout } from './layoutJob.ts';
import { createPalette } from './palette.ts';
import { createQuality } from './quality.ts';
import { buildScene, DEPTH_REACH, type Scene } from './scene.ts';
import { createShade } from './shade.ts';
import { createSparkShapes } from './sparkShapes.ts';
import { createSparks, type Sparks } from './sparks.ts';
import { createStillRenderer, type StillRenderer } from './still.ts';
import type { GraphData, GraphPositions, GraphStatus, GraphView, GraphViewOptions, Insets, OverlayBox, RendererMode } from './types.ts';
import { createWebglRenderer, type WebglRenderer } from './webgl.ts';

const LARGEST_PIXEL_RATIO = 2;
const MAX_ZOOM = 4;
const FIT_MAX_ZOOM = 1.25;
/** Room for dendrites and labels around the outermost nodes, in world units. */
const FIT_MARGIN = 72;
const INSETS: Insets = { top: 28, right: 28, bottom: 28, left: 28 };
const MOVE_MS = 300;
const LIGHT_MS = 170;
const APPEAR_MS = 700;
/** A display can run at 144 Hz, but slow sparks gain nothing from more than about 60. */
const CALM_FRAME_MS = 12;
/** While only drifting, labels are arranged this often. In between they follow their nodes. */
const ARRANGE_MS = 350;
const DRIFT_SECONDS = 38;
const REDRAW_MS = 160;
/** A lost context normally comes back within a second. */
const RESTORE_MS = 4000;
const PAN_STEP = 64;
const ZOOM_STEP = 1.4;
const NORMAL_LIGHT = 100;

/**
 * The project map. Builds its own elements inside `host`, which must have a size, and removes them on `dispose`.
 * Decoration (sparks, breathing, drift) carries no information; `setActive` makes the sparks follow real work.
 */
export const createGraphView = (host: HTMLElement, options: GraphViewOptions): GraphView => {
  let palette = createPalette(options.theme);

  const surface = document.createElement('div');
  surface.tabIndex = 0;
  surface.setAttribute('role', 'application');
  surface.setAttribute('aria-label', options.ariaLabel);
  // Set through the object model, not as an attribute: the page's policy forbids style attributes.
  Object.assign(surface.style, { position: 'relative', width: '100%', height: '100%', overflow: 'hidden', touchAction: 'none', userSelect: 'none', cursor: 'grab' });
  const addCanvas = (before: Node | null): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
    return surface.insertBefore(canvas, before);
  };
  const labelCanvas = addCanvas(null);
  const shade = createShade();
  surface.insertBefore(shade.element, labelCanvas);
  let sceneCanvas = addCanvas(shade.element);
  host.append(surface);

  let disposed = false;
  const cleanups: (() => void)[] = [];
  const listen = <K extends string>(target: EventTarget, type: K, listener: (event: never) => void, settings?: AddEventListenerOptions): void => {
    target.addEventListener(type, listener as unknown as EventListener, settings);
    cleanups.push(() => target.removeEventListener(type, listener as unknown as EventListener, settings));
  };

  const labels: LabelLayer | null = createLabelLayer(labelCanvas);
  const quality = createQuality();
  const shapes = createSparkShapes();
  const known = new Map<string, readonly [number, number]>();

  // What is on the screen.
  let graph: PreparedGraph = prepareGraph({ root: null, nodes: [], edges: [] });
  let positions = new Float32Array(0);
  let scene: Scene = buildScene(graph, positions, palette);
  let sparks: Sparks = createSparks([]);
  /** Accepted, but still waiting for its positions. */
  let nextGraph: PreparedGraph | null = null;
  let cancelLayout: (() => void) | null = null;

  let size: Size = { width: 0, height: 0 };
  let pixelRatio = 1;
  let insets: Insets = { ...INSETS, ...options.insets };
  let overlays: readonly OverlayBox[] = [];
  let camera: Camera = { x: 0, y: 0, zoom: 1 };
  let move: { from: Camera; to: Camera; start: number } | null = null;
  /** Once the user has moved the map, it stays where they put it. */
  let isOwnView = false;
  let hasAppeared = false;

  let paused = options.paused ?? false;
  let showLabels = options.labels ?? true;
  let drift = options.drift ?? false;
  let isOnScreen = true;
  let hovered: number | null = null;
  let selectedId: string | null = null;
  let filter: { query: string } | { ids: ReadonlySet<string> } | null = null;
  let activeIds: ReadonlySet<string> = new Set();

  let matched: ReadonlySet<number> | null = null;
  let light = new Float32Array(0);
  let lightGoal = new Float32Array(0);
  let lightBytes = new Uint8Array(0);
  let driftShare = 0;
  let driftSeconds = 0;
  let sparkSeconds = 0;
  let fade = 0;

  let webgl: WebglRenderer | null = null;
  let still: StillRenderer | null = null;
  let mode: RendererMode = 'none';
  let isContextLost = false;
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  let redrawTimer: ReturnType<typeof setTimeout> | undefined;

  const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const isCalm = (): boolean => motionQuery?.matches ?? false;
  const hasSize = (): boolean => size.width > 0 && size.height > 0;
  const isLooping = (): boolean =>
    !disposed && mode === 'webgl' && !isContextLost && !paused && !isCalm() && !document.hidden && isOnScreen && hasSize() && graph.nodes.length > 0;

  let lastStatus = '';
  const getStatus = (): GraphStatus => ({ renderer: mode, layout: nextGraph ? 'running' : 'idle', animating: isLooping(), reducedMotion: isCalm() });
  const reportStatus = (): void => {
    const status = getStatus();
    const text = JSON.stringify(status);
    if (disposed || text === lastStatus) return;
    lastStatus = text;
    options.onStatus?.(status);
  };

  // --- Frames -------------------------------------------------------------------------------------------------

  let handle = 0;
  let isDirty = true;
  let mustArrange = true;
  let lastFrame = 0;
  let lastArranged = 0;
  let wasLooping = false;
  let isLightMoving = false;

  const schedule = (): void => {
    if (!handle && !disposed && !document.hidden && hasSize()) handle = requestAnimationFrame(frame);
  };
  /** Something changed that must show, whether or not the loop runs. */
  const invalidate = (arrange = true): void => {
    isDirty = true;
    mustArrange ||= arrange;
    schedule();
    reportStatus();
  };

  const tilt = (): [number, number] => {
    const turn = (driftSeconds / DRIFT_SECONDS) * Math.PI * 2;
    return [Math.sin(turn) * driftShare, Math.sin(turn * 0.62 + 0.9) * 0.55 * driftShare];
  };
  const project = (i: number): { x: number; y: number } => {
    const reach = (graph.nodes[i]?.depth ?? 0) * DEPTH_REACH;
    const [tx, ty] = tilt();
    return toScreen(camera, size, positions[2 * i]! + tx * reach, positions[2 * i + 1]! + ty * reach);
  };
  // The node shader uses the same curve, so labels and pointer agree with the picture.
  const bodyRadius = (i: number): number => Math.max(1.6, graph.nodes[i]!.radius * camera.zoom ** 0.72);

  /** Moves the brightness of every node towards its goal. Returns whether it has not arrived. */
  const easeLight = (share: number): boolean => {
    let moving = false;
    for (let i = 0; i < light.length; i++) {
      const rest = lightGoal[i]! - light[i]!;
      if (rest === 0) continue;
      if (Math.abs(rest) <= share) light[i] = lightGoal[i]!;
      else {
        light[i] = light[i]! + Math.sign(rest) * share;
        moving = true;
      }
      lightBytes[i] = Math.round(Math.min(2.55, light[i]!) * NORMAL_LIGHT);
    }
    return moving;
  };

  const redrawStill = (): void => {
    redrawTimer = undefined;
    if (disposed || !still || !hasSize()) return;
    still.redraw(camera, lightBytes, selectedId === null ? -1 : (graph.index.get(selectedId) ?? -1));
    still.show(camera);
  };

  function frame(now: number): void {
    handle = 0;
    if (disposed || !hasSize()) return;
    const looping = isLooping();
    const elapsed = lastFrame ? now - lastFrame : 16;
    if (looping && !isDirty && !move && elapsed < CALM_FRAME_MS) return schedule();
    lastFrame = now;
    if (looping && wasLooping) quality.frame(elapsed);
    wasLooping = looping;
    applyPixelRatio();
    // After a pause the time since the last frame says nothing. A long step would make everything jump.
    const seconds = Math.min(0.05, elapsed / 1000);
    const calm = isCalm() || mode !== 'webgl';

    let more = false;
    if (move) {
      const t = calm ? 1 : (now - move.start) / MOVE_MS;
      camera = interpolateCamera(move.from, move.to, t);
      if (t >= 1) move = null;
      else more = true;
      mustArrange = true;
    }
    if (looping) {
      sparkSeconds += seconds;
      const goal = drift ? 1 : 0;
      driftShare += Math.min(seconds / 2, Math.max(-seconds / 2, goal - driftShare));
      if (driftShare > 0) driftSeconds += seconds;
    }
    if (graph.nodes.length) fade = calm ? 1 : Math.min(1, fade + (seconds * 1000) / APPEAR_MS);
    if (fade < 1) more = true;
    // Dimmed nodes give up their labels, so the labels are arranged once more when the light has settled.
    if (easeLight(calm ? 10 : (seconds * 1000) / LIGHT_MS)) more = isLightMoving = true;
    else if (isLightMoving) {
      isLightMoving = false;
      mustArrange = true;
    }

    if (mode === 'webgl' && webgl && !isContextLost) {
      if (isCalm()) [shapes.tails.clear(), (shapes.heads.count = 0)];
      else if (looping || isDirty) shapes.update(sparks.step(looping ? seconds : 0), scene, graph, palette, lightBytes);
      webgl.draw({
        camera,
        pixelRatio,
        seconds: sparkSeconds,
        tilt: tilt(),
        fade: 1 - (1 - fade) ** 2,
        chosen: selectedId === null ? -1 : (graph.index.get(selectedId) ?? -1),
        light: lightBytes,
        sparkTails: shapes.tails,
        sparkHeads: shapes.heads,
      });
    } else still?.show(camera);

    if (driftShare > 0 && now - lastArranged > ARRANGE_MS) mustArrange = true;
    if (mustArrange) lastArranged = now;
    const focus = [hovered, selectedId === null ? null : (graph.index.get(selectedId) ?? null)].filter(i => i !== null);
    // Most of the time only the sparks move, and then the labels on the canvas are still right.
    const fading = (isDirty || mustArrange || driftShare > 0) && labels?.draw({
      size,
      pixelRatio: Math.min(LARGEST_PIXEL_RATIO, devicePixelRatio || 1),
      at: project,
      radius: bodyRadius,
      light: lightBytes,
      focus,
      preferred: matched,
      visible: showLabels,
      overlays,
      arrange: mustArrange,
      fade: calm ? 1 : (seconds * 1000) / LIGHT_MS,
    });
    if (fading) more = true;
    isDirty = mustArrange = false;
    if (more) isDirty = true;
    if (more || looping) schedule();
    else lastFrame = 0;
  }

  // --- Size and camera ---------------------------------------------------------------------------------------

  function applyPixelRatio(): void {
    const wanted = Math.min(LARGEST_PIXEL_RATIO, devicePixelRatio || 1);
    const next = mode === 'webgl' ? Math.max(Math.min(wanted, 0.75), wanted * quality.scale()) : wanted;
    const changed = next !== pixelRatio;
    pixelRatio = next;
    webgl?.resize(size, pixelRatio);
    if (changed && still) {
      still.resize(size, pixelRatio);
      redrawSoon();
    }
  }
  function redrawSoon(): void {
    if (mode !== 'static') return;
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(redrawStill, REDRAW_MS);
  }

  /** On a small host the insets may not eat the whole picture. */
  const scaledInsets = (): Insets => {
    const room = Math.min(1, size.width / 480, size.height / 480);
    return { top: insets.top * room, right: insets.right * room, bottom: insets.bottom * room, left: insets.left * room };
  };
  const fitted = (): Camera => {
    const { minX, minY, maxX, maxY } = boundsOf(positions);
    return fitCamera({ minX: minX - FIT_MARGIN, minY: minY - FIT_MARGIN, maxX: maxX + FIT_MARGIN, maxY: maxY + FIT_MARGIN }, size, scaledInsets(), FIT_MAX_ZOOM);
  };
  const zoomLimits = (): { min: number; max: number } => ({ min: Math.min(0.2, fitted().zoom * 0.6), max: MAX_ZOOM });

  const setCamera = (next: Camera): void => {
    camera = next;
    move = null;
    redrawSoon();
    invalidate();
  };
  const moveCamera = (to: Camera, animated = true): void => {
    if (!animated || isCalm() || mode !== 'webgl' || !hasSize() || !hasAppeared) return setCamera(to);
    move = { from: camera, to, start: performance.now() };
    invalidate();
  };
  /** How far the middle of the free part of the map is from the middle of the map. */
  const freeOffset = (): [number, number] => [(insets.left - insets.right) / 2, (insets.top - insets.bottom) / 2];
  /** Starting from where a running movement will end, so quick clicks add up. */
  const zoomBy = (factor: number, x = size.width / 2 + freeOffset()[0], y = size.height / 2 + freeOffset()[1]): void => {
    isOwnView = true;
    moveCamera(zoomAt(move?.to ?? camera, size, x, y, factor, zoomLimits()));
  };

  const resize = (): void => {
    if (disposed) return;
    const next = { width: surface.clientWidth, height: surface.clientHeight };
    if (next.width === size.width && next.height === size.height) return;
    size = next;
    if (!hasSize()) return reportStatus();
    webgl?.resize(size, pixelRatio);
    still?.resize(size, pixelRatio);
    if (!isOwnView) camera = fitted();
    move = null;
    redrawSoon();
    invalidate();
    // Setting the size of a canvas clears it. Drawing now, and not in the next frame, avoids a flash.
    if (!document.hidden && mode === 'webgl') {
      cancelAnimationFrame(handle);
      handle = 0;
      frame(performance.now());
    }
  };

  // --- Graph -------------------------------------------------------------------------------------------------

  const updateLight = (): void => {
    const { nodes, edges, index } = graph;
    matched =
      filter === null
        ? null
        : new Set('query' in filter ? matchNodes(graph, filter.query).map(id => index.get(id)!) : [...filter.ids].flatMap(id => index.get(id) ?? []));
    const selected = selectedId === null ? null : (index.get(selectedId) ?? null);
    const focus = hovered ?? selected;
    const near = new Set<number>();
    if (focus !== null) {
      near.add(focus);
      for (const { a, b } of edges) if (a === focus || b === focus) near.add(a).add(b);
    }
    const rest = matched ? 0.22 : focus === null ? 1 : hovered === null ? 0.42 : 0.62;
    nodes.forEach((_, i) => {
      lightGoal[i] = i === focus || i === selected ? 1.35 : matched ? (matched.has(i) ? 1.25 : near.has(i) ? 0.6 : rest) : near.has(i) ? 1.15 : rest;
    });
    if (mode === 'static') {
      easeLight(10);
      redrawSoon();
    }
    invalidate();
  };

  const updateActive = (): void => {
    const isActive = (i: number): boolean => activeIds.has(graph.nodes[i]!.id);
    sparks.setActive(graph.edges.flatMap(({ a, b }, i) => (isActive(a) || isActive(b) ? [i] : [])));
  };

  const showScene = (): void => {
    scene = buildScene(graph, positions, palette);
    webgl?.setScene(scene, palette);
    still?.setScene(scene, palette);
    labels?.setGraph(graph, palette);
    surface.style.backgroundColor = options.theme.background;
    shade.set(overlays, palette.background);
  };

  const applyGraph = (next: PreparedGraph, xy: Float32Array): void => {
    const oldLight = new Map(graph.nodes.map(({ id }, i) => [id, light[i]!]));
    graph = next;
    positions = new Float32Array(xy);
    nextGraph = cancelLayout = null;
    next.nodes.forEach(({ id, isRoot }, i) => {
      if (!isRoot) known.set(id, [xy[2 * i]!, xy[2 * i + 1]!]);
    });
    light = Float32Array.from(next.nodes, ({ id }) => oldLight.get(id) ?? (hasAppeared ? 0 : 1));
    lightGoal = new Float32Array(light.length).fill(1);
    lightBytes = Uint8Array.from(light, value => Math.round(value * NORMAL_LIGHT));
    hovered = null;
    showScene();
    sparks = createSparks(scene.paths.map(({ length }) => length));
    updateActive();
    if (selectedId !== null && hasAppeared && !next.index.has(selectedId)) {
      selectedId = null;
      options.onSelect?.(null);
      if (disposed) return;
    }
    if (hasSize() && !isOwnView) moveCamera(fitted());
    if (next.nodes.length) hasAppeared = true;
    if (mode === 'static') {
      // The first drawing should not wait for the user to keep still.
      easeLight(10);
      clearTimeout(redrawTimer);
      redrawTimer = setTimeout(redrawStill, 0);
    }
    updateLight();
  };

  /**
   * Shape of the room for the map. The sides are left out: a panel that happens to be open must not make the map
   * narrow, because it is laid out once and then kept.
   */
  const freeAspect = (): number => {
    const { top, bottom } = scaledInsets();
    return hasSize() ? size.width / Math.max(1, size.height - top - bottom) : 0;
  };

  const layOut = (next: PreparedGraph): void => {
    cancelLayout?.();
    cancelLayout = null;
    const input = layoutInput(next, known, freeAspect());
    if (!input.pending) return applyGraph(next, input.start);
    nextGraph = next;
    cancelLayout = startLayout(input, xy => {
      if (disposed) return;
      applyGraph(next, xy);
      options.onPositions?.(exportPositions());
    });
    reportStatus();
  };

  const exportPositions = (): GraphPositions => ({
    version: 1,
    nodes: Object.fromEntries(graph.nodes.flatMap(({ id, isRoot }, i) => (isRoot ? [] : [[id, [positions[2 * i]!, positions[2 * i + 1]!] as const]]))),
  });
  /** Saved places come from storage, so their shape is not trusted. */
  const remember = (saved: GraphPositions | null | undefined): void => {
    if (saved?.version !== 1 || typeof saved.nodes !== 'object' || saved.nodes === null) return;
    for (const [id, place] of Object.entries(saved.nodes)) if (isPlace(place)) known.set(id, place);
  };

  // --- Renderer ----------------------------------------------------------------------------------------------

  const useStill = (): void => {
    webgl?.dispose();
    webgl = null;
    // A canvas keeps its first kind of context for ever, so the other kind needs a new one.
    sceneCanvas.remove();
    sceneCanvas = addCanvas(shade.element);
    still = createStillRenderer(sceneCanvas);
    mode = still ? 'static' : 'none';
    still?.setScene(scene, palette);
    still?.resize(size, pixelRatio);
    fade = 1;
    driftShare = 0;
    clearTimeout(redrawTimer);
    redrawStill();
    invalidate();
  };
  const useWebgl = (): boolean => {
    try {
      webgl = createWebglRenderer(sceneCanvas);
    } catch (error) {
      // The still drawing covers for it, but a shader that fails on some card must not go unnoticed.
      console.error(error);
      webgl = null;
    }
    if (!webgl) return false;
    mode = 'webgl';
    webgl.setScene(scene, palette);
    webgl.resize(size, pixelRatio);
    return true;
  };
  if (options.renderer === 'static' || !useWebgl()) useStill();
  else {
    const canvas = sceneCanvas;
    listen(canvas, 'webglcontextlost', (event: Event) => {
      // Without this the browser never gives the context back.
      event.preventDefault();
      isContextLost = true;
      reportStatus();
      restoreTimer = setTimeout(useStill, RESTORE_MS);
    });
    listen(canvas, 'webglcontextrestored', () => {
      clearTimeout(restoreTimer);
      if (disposed || mode !== 'webgl') return;
      isContextLost = false;
      if (!useWebgl()) useStill();
      invalidate();
    });
  }

  // --- Input -------------------------------------------------------------------------------------------------

  const local = (event: MouseEvent): [number, number] => {
    const box = surface.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  const pick = (x: number, y: number, kind: PointerKind): number | null => {
    let best: number | null = null;
    let bestDistance = Infinity;
    for (let i = 0; i < graph.nodes.length; i++) {
      const at = project(i);
      const distance = Math.hypot(at.x - x, at.y - y);
      if (distance < bestDistance && distance <= Math.max(kind === 'touch' ? 26 : 13, bodyRadius(i) * 1.6)) [best, bestDistance] = [i, distance];
    }
    return best ?? labels?.hit(x, y) ?? null;
  };
  const hover = (i: number | null): void => {
    if (i === hovered) return;
    hovered = i;
    surface.style.cursor = i === null ? 'grab' : 'pointer';
    updateLight();
    options.onHover?.(i === null ? null : graph.nodes[i]!.id);
  };
  const choose = (id: string | null): void => {
    if (id === selectedId) return;
    selectedId = id;
    updateLight();
    options.onSelect?.(id);
  };

  const gestures = createGestures({
    pan: (dx, dy) => {
      isOwnView = true;
      setCamera(panCamera(camera, dx, dy));
    },
    pinch: (x, y, factor, dx, dy) => {
      isOwnView = true;
      setCamera(zoomAt(panCamera(camera, dx, dy), size, x, y, factor, zoomLimits()));
    },
    tap: (x, y, kind, count) => {
      const node = pick(x, y, kind);
      if (node === null) {
        if (count === 2) return zoomBy(1.8, x, y);
        return choose(null);
      }
      const { id } = graph.nodes[node]!;
      const wasSelected = id === selectedId;
      choose(id);
      if (count === 2 && wasSelected) options.onOpen?.(id);
    },
    end: () => undefined,
  });

  listen(surface, 'pointerdown', (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    try {
      surface.setPointerCapture(event.pointerId);
    } catch {
      // The pointer can already be gone. The gesture still works inside the map.
    }
    gestures.down(event.pointerId, ...local(event), event.pointerType as PointerKind, event.timeStamp);
  });
  listen(surface, 'pointermove', (event: PointerEvent) => {
    const at = local(event);
    if (event.pointerType === 'mouse' && !event.buttons) hover(pick(...at, 'mouse'));
    else gestures.move(event.pointerId, ...at);
    if (event.buttons && event.pointerType === 'mouse') surface.style.cursor = 'grabbing';
  });
  listen(surface, 'pointerup', (event: PointerEvent) => {
    gestures.up(event.pointerId, ...local(event), event.timeStamp);
    surface.style.cursor = hovered === null ? 'grab' : 'pointer';
  });
  listen(surface, 'pointercancel', (event: PointerEvent) => gestures.cancel(event.pointerId));
  listen(surface, 'pointerleave', () => hover(null));
  listen(
    surface,
    'wheel',
    (event: WheelEvent) => {
      event.preventDefault();
      isOwnView = true;
      setCamera(zoomAt(camera, size, ...local(event), wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey), zoomLimits()));
    },
    // The page behind the map must not scroll as well.
    { passive: false },
  );
  const panBy = (dx: number, dy: number): void => {
    if (disposed) return;
    isOwnView = true;
    moveCamera(panCamera(move?.to ?? camera, dx, dy));
  };
  const fit = (): void => {
    if (disposed) return;
    isOwnView = false;
    if (hasSize()) moveCamera(fitted());
  };
  const keys: Readonly<Record<string, () => void>> = {
    ArrowLeft: () => panBy(PAN_STEP, 0),
    ArrowRight: () => panBy(-PAN_STEP, 0),
    ArrowUp: () => panBy(0, PAN_STEP),
    ArrowDown: () => panBy(0, -PAN_STEP),
    '+': () => zoomBy(ZOOM_STEP),
    '=': () => zoomBy(ZOOM_STEP),
    '-': () => zoomBy(1 / ZOOM_STEP),
    '0': fit,
  };
  listen(surface, 'keydown', (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter' && selectedId !== null) options.onOpen?.(selectedId);
    // Escape also closes dialogs and full screen around the map, so it is only used up when there is a selection.
    else if (event.key === 'Escape' && selectedId !== null) choose(null);
    else if (keys[event.key]) keys[event.key]!();
    else return;
    event.preventDefault();
  });

  // --- Surroundings ------------------------------------------------------------------------------------------

  const onVisibility = (): void => {
    lastFrame = 0;
    if (document.hidden) {
      cancelAnimationFrame(handle);
      handle = 0;
      reportStatus();
    } else invalidate();
  };
  listen(document, 'visibilitychange', onVisibility);
  // Moving the window to a screen with another pixel density changes no size that the observer below sees.
  listen(window, 'resize', () => invalidate());
  if (motionQuery) listen(motionQuery, 'change', () => invalidate());
  if (document.fonts) {
    listen(document.fonts, 'loadingdone', () => {
      labels?.setGraph(graph, palette);
      invalidate();
    });
  }
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    cleanups.push(() => observer.disconnect());
  }
  if (typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(entries => {
      isOnScreen = entries.at(-1)!.isIntersecting;
      if (isOnScreen) invalidate();
      else reportStatus();
    });
    observer.observe(surface);
    cleanups.push(() => observer.disconnect());
  }
  remember(options.positions);
  showScene();
  resize();

  return {
    setData: data => {
      if (!disposed) layOut(prepareGraph(data satisfies GraphData));
    },
    setTheme: theme => {
      if (disposed) return;
      palette = createPalette(theme);
      options = { ...options, theme };
      showScene();
      redrawSoon();
      invalidate();
    },
    search: query => {
      if (disposed) return [];
      filter = query.trim() ? { query } : null;
      updateLight();
      return filter ? matchNodes(nextGraph ?? graph, query) : [];
    },
    setHighlight: ids => {
      if (disposed) return;
      filter = ids && { ids: new Set(ids) };
      updateLight();
    },
    setActive: ids => {
      activeIds = new Set(ids);
      updateActive();
    },
    select: id => {
      if (disposed) return;
      selectedId = id;
      updateLight();
    },
    focusNode: id => {
      const i = graph.index.get(id);
      if (disposed || i === undefined) return false;
      isOwnView = true;
      const zoom = Math.max(camera.zoom, 0.9);
      const [left, top] = freeOffset();
      moveCamera({ x: positions[2 * i]! - left / zoom, y: positions[2 * i + 1]! - top / zoom, zoom });
      return true;
    },
    zoomIn: () => zoomBy(ZOOM_STEP),
    zoomOut: () => zoomBy(1 / ZOOM_STEP),
    fit,
    panBy,
    setPaused: value => {
      paused = value;
      invalidate(false);
    },
    setLabels: value => {
      showLabels = value;
      invalidate();
    },
    setDrift: value => {
      drift = value;
      invalidate(false);
    },
    setInsets: value => {
      insets = { ...insets, ...value };
      if (!isOwnView && hasSize() && hasAppeared) moveCamera(fitted());
    },
    setOverlays: value => {
      if (disposed) return;
      overlays = value;
      shade.set(overlays, palette.background);
      invalidate();
    },
    resize,
    exportPositions,
    importPositions: saved => {
      if (disposed) return;
      remember(saved);
      layOut(nextGraph ?? graph);
    },
    getStatus,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelLayout?.();
      cancelAnimationFrame(handle);
      clearTimeout(restoreTimer);
      clearTimeout(redrawTimer);
      for (const cleanup of cleanups) cleanup();
      webgl?.dispose();
      surface.remove();
    },
  };
};
