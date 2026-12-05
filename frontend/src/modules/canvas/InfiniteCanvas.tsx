import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlignHorizontalDistributeCenter,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalDistributeCenter,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  ArrowRight,
  BringToFront,
  Circle,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Diamond,
  Eye,
  EyeOff,
  FileJson,
  Frame,
  Group,
  ImageDown,
  Image as ImageIcon,
  Link2,
  Lock,
  Magnet,
  Map as MapIcon,
  Minus,
  MousePointer2,
  PenLine,
  Plus,
  RotateCcw,
  RotateCw,
  SendToBack,
  Spline,
  Square,
  StickyNote,
  Trash2,
  Triangle,
  Type,
  Ungroup,
  Unlock,
  Waypoints,
} from "lucide-react";
import { downloadCanvasJson, downloadCanvasPng } from "./exporter";
import { ConnectorPanel } from "./ConnectorPanel";
import {
  clampZoom,
  createId,
  createNodeOfType,
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_DEFAULT_SIZE,
  NODE_TYPE_LABELS,
  NOTE_COLORS,
  noteColorValue,
  screenToWorld,
  type Canvas,
  type CanvasNode,
  type CanvasNodeType,
  type CanvasViewport,
} from "./model";
import {
  SIDE_ANCHORS,
  anchorToWorld,
  arrowhead,
  dashArray,
  distance,
  nearestOnPoints,
  pointInsideShape,
  rotateAround,
  rotateVector,
  shapeKindForNodeType,
  unrotateAround,
  type Anchor,
  type ArrowKind,
  type LineCap,
  type LineType,
  type Point,
} from "./geometry";
import {
  applyNodeDeletion,
  attachmentAt,
  attachEndpoint,
  bakePathRotation,
  defaultArrows,
  defaultStyle,
  detachEndpoint,
  facingAnchor,
  getConnectorData,
  isConnectableNode,
  isPathNode,
  nodeBox,
  normalizeConnectorData,
  remapPathReferences,
  resolvePath,
  scalePathData,
  syncPathBBox,
  translatePathData,
  withConnectorData,
  type ConnectorData,
  type ConnectorEndpoint,
  type Routing,
  type ResolvedPath,
} from "./connectors";
import { commitHistory, emptyHistory, redoHistory, undoHistory, MAX_HISTORY, type History } from "./history";

type Props = {
  canvas: Canvas;
  /** Functional update of this canvas; parent persists it. */
  onUpdate: (updater: (prev: Canvas) => Canvas) => void;
};

const GRID = 24;
const ZOOM_STEP = 1.15;

type ResizeHandle = "tl" | "tc" | "tr" | "ml" | "mr" | "bl" | "bc" | "br";

/** Tools that draw path (line/connector) nodes instead of placing shapes. */
export type PathDrawTool = "line" | "arrow" | "connector" | "curved" | "elbow" | "freeform";
export type ToolId = CanvasNodeType | PathDrawTool | "select";

const PATH_DRAW_TOOLS: Record<PathDrawTool, { routing: Routing; nodeType: "line" | "connector"; endArrow: ArrowKind }> = {
  line: { routing: "straight", nodeType: "line", endArrow: "none" },
  arrow: { routing: "straight", nodeType: "line", endArrow: "triangle" },
  connector: { routing: "straight", nodeType: "connector", endArrow: "triangle" },
  curved: { routing: "curved", nodeType: "connector", endArrow: "triangle" },
  elbow: { routing: "elbow", nodeType: "connector", endArrow: "triangle" },
  freeform: { routing: "freeform", nodeType: "connector", endArrow: "triangle" },
};

/** Tool hint copy shown in the bottom bar (falls back to node type labels). */
const TOOL_LABELS: Record<string, string> = {
  select: "Select",
  line: "Line",
  arrow: "Arrow",
  connector: "Connector",
  curved: "Curved connector",
  elbow: "Elbow connector",
  freeform: "Freeform connector",
  note: "Sticky note",
  text: "Text",
  rectangle: "Rectangle",
  circle: "Ellipse",
  diamond: "Diamond",
  triangle: "Triangle",
  image: "Image",
  frame: "Frame",
};

const RESIZE_HANDLES: ResizeHandle[] = ["tl", "tc", "tr", "ml", "mr", "bl", "bc", "br"];
const HANDLE_SIZE = 8;
const ROTATE_HANDLE_OFFSET = 30;
const ROTATE_HANDLE_SIZE = 18;
const MIN_NODE_WIDTH = 20;
const MIN_NODE_HEIGHT = 20;
const MAX_NODE_DIMENSION = 2000;
const SNAP_THRESHOLD_PX = 6;
/** Screen-constant radius (world units) in which a pointer snaps to a shape. */
const ATTACH_SNAP_PX = 28;
/** Diameter (screen px) of the attachment anchors revealed while drawing. */
const ATTACH_DOT_SIZE = 12;
/** Minimum world-space drag before a draw gesture creates real geometry. */
const MIN_DRAW_DISTANCE = 6;
/** Coalescing window for style/slider edits so a drag is one history entry. */
const EDIT_COALESCE_MS = 900;

type GuideLines = { vertical: number[]; horizontal: number[] };
const EMPTY_GUIDES: GuideLines = { vertical: [], horizontal: [] };

/** An in-progress edit of one handle on a path (line/connector) node. */
type PathGesture = {
  kind: "body" | "endpoint" | "waypoint" | "control" | "label";
  nodeId: string;
  /** Endpoint side, waypoint index, or control index depending on `kind`. */
  index: number;
  side: "source" | "target" | null;
  startSurface: Point;
  startPointer: Point;
  /** Stored (pre-rotation) geometry captured at gesture start. */
  raw: ResolvedPath["raw"] | null;
  controlOffsets: Point[][];
  labelOffset: Point;
  labelPoint: Point;
  startNodes: CanvasNode[];
  wasSelected: boolean;
  moved: boolean;
  pointerId: number;
};

/** All ids belonging to the same group as `node` (itself if ungrouped). */
function groupMemberIds(nodes: CanvasNode[], node: CanvasNode): string[] {
  const groupId = typeof node.data.groupId === "string" ? node.data.groupId : null;
  if (!groupId) return [node.id];
  const ids = nodes
    .filter(n => !isPathNode(n) && n.data.groupId === groupId)
    .map(n => n.id);
  return ids.length > 0 ? ids : [node.id];
}

/** A path whose both endpoints are glued to shapes — dragging it is a no-op. */
function isFullyAttachedPath(node: CanvasNode): boolean {
  const data = getConnectorData(node);
  return Boolean(data.source?.nodeId && data.target?.nodeId);
}

type SnapResult = { dx: number; dy: number; guides: GuideLines };

/**
 * Compute a snapped drag delta: align the dragged node's left/centre/right and
 * top/middle/bottom to any other node's edges/centres within a screen-constant
 * threshold, falling back to the background grid on an axis with no object hit.
 * Returns the adjusted deltas plus the world-space guide lines to draw.
 */
function computeSnap(
  primaryId: string,
  snapshot: CanvasNode[],
  allNodes: CanvasNode[],
  dx: number,
  dy: number,
  zoom: number,
): SnapResult {
  const primary = snapshot.find(n => n.id === primaryId) ?? snapshot[0];
  if (!primary) return { dx, dy, guides: EMPTY_GUIDES };
  const threshold = SNAP_THRESHOLD_PX / zoom;
  const snapshotIds = new Set(snapshot.map(n => n.id));
  const others = allNodes.filter(
    n => !isPathNode(n) && n.visible !== false && !snapshotIds.has(n.id),
  );

  const left = primary.x + dx;
  const top = primary.y + dy;
  const movingX = [left, left + primary.width / 2, left + primary.width];
  const movingY = [top, top + primary.height / 2, top + primary.height];

  let bestX: { delta: number; guide: number } | null = null;
  let bestY: { delta: number; guide: number } | null = null;

  for (const other of others) {
    const staticX = [other.x, other.x + other.width / 2, other.x + other.width];
    const staticY = [other.y, other.y + other.height / 2, other.y + other.height];
    for (const m of movingX) {
      for (const s of staticX) {
        const delta = s - m;
        if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) {
          bestX = { delta, guide: s };
        }
      }
    }
    for (const m of movingY) {
      for (const s of staticY) {
        const delta = s - m;
        if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) {
          bestY = { delta, guide: s };
        }
      }
    }
  }

  let snappedDx = dx;
  let snappedDy = dy;
  const vertical: number[] = [];
  const horizontal: number[] = [];

  if (bestX) {
    snappedDx += bestX.delta;
    vertical.push(bestX.guide);
  } else {
    const target = Math.round((primary.x + dx) / GRID) * GRID;
    if (Math.abs(target - (primary.x + dx)) <= threshold) snappedDx = target - primary.x;
  }
  if (bestY) {
    snappedDy += bestY.delta;
    horizontal.push(bestY.guide);
  } else {
    const target = Math.round((primary.y + dy) / GRID) * GRID;
    if (Math.abs(target - (primary.y + dy)) <= threshold) snappedDy = target - primary.y;
  }

  const guides: GuideLines =
    vertical.length === 0 && horizontal.length === 0
      ? EMPTY_GUIDES
      : { vertical, horizontal };
  return { dx: snappedDx, dy: snappedDy, guides };
}

/** World-space centre of a node. */
function nodeCenter(node: CanvasNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

/**
 * Position a resize handle relative to its node's box. Sizes are divided by the
 * viewport zoom so the affordance stays a constant size on screen, while the
 * node itself lives in (scaled) world units.
 */
function handleStyle(handle: ResizeHandle, zoom: number): React.CSSProperties {
  const size = HANDLE_SIZE / zoom;
  const half = size / 2;
  const base: React.CSSProperties = {
    position: "absolute",
    width: size,
    height: size,
    boxSizing: "border-box",
    background: "#fff",
    border: `${Math.max(1, 1.5 / zoom)}px solid var(--brand-primary, #6855C5)`,
    borderRadius: "50%",
    touchAction: "none",
  };
  switch (handle) {
    case "tl": return { ...base, left: -half, top: -half };
    case "tc": return { ...base, left: `calc(50% - ${half}px)`, top: -half };
    case "tr": return { ...base, right: -half, top: -half };
    case "ml": return { ...base, left: -half, top: `calc(50% - ${half}px)` };
    case "mr": return { ...base, right: -half, top: `calc(50% - ${half}px)` };
    case "bl": return { ...base, left: -half, bottom: -half };
    case "bc": return { ...base, left: `calc(50% - ${half}px)`, bottom: -half };
    case "br": return { ...base, right: -half, bottom: -half };
  }
}

export function InfiniteCanvas({ canvas, onUpdate }: Props) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const viewport = canvas.viewport;
  const nodes = canvas.nodes;

  // Keep a live ref of viewport for native (non-passive) listeners.
  const vpRef = useRef<CanvasViewport>(viewport);
  vpRef.current = viewport;

  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
  const [panning, setPanning] = useState(false);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [resizeHandle, setResizeHandle] = useState<"tl" | "tc" | "tr" | "ml" | "mr" | "bl" | "bc" | "br" | null>(null);
  const [marquee, setMarquee] = useState<{ start: { x: number; y: number }; end: { x: number; y: number } | null }>({ start: { x: 0, y: 0 }, end: null });
  // (Drag snapshot + drag-start state are stored in refs; see the drag section.)
  // For resize: store the node being resized and its original dimensions at resize start
  const [resizeStartNode, setResizeStartNode] = useState<CanvasNode | null>(null);
  const [resizeStartDimensions, setResizeStartDimensions] = useState<{ width: number; height: number }>({ width: 200, height: 160 });
  // Clipboard: copied/cut nodes with offset
  const [clipboardNodes, setClipboardNodes] = useState<CanvasNode[]>([]);
  // Active drawing tool; "select" is the default pointer mode.
  const [activeTool, setActiveTool] = useState<ToolId>("select");
  // Hidden nodes are only shown while this is on, so they stay recoverable.
  const [showHidden, setShowHidden] = useState(false);
  // Draft for the image URL field shown when a single image node is selected.
  const [imageUrlDraft, setImageUrlDraft] = useState("");
  // Node currently in inline text-edit mode (double-click to enter).
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  // Connector label currently being edited inline (double-click to enter).
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  // Smart-guide lines (world coordinates) shown while dragging.
  const [guides, setGuides] = useState<GuideLines>(EMPTY_GUIDES);
  // Snapping is on by default; Alt temporarily disables it during a drag.
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [showMinimap, setShowMinimap] = useState(true);
  // Measured surface size drives the minimap viewport rectangle.
  const [surfaceSize, setSurfaceSize] = useState({ width: 0, height: 0 });
  // Transient status message shown over the canvas (e.g. export results).
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  // Rotation gesture state (single selected node).
  const rotationDrag = useRef<{
    id: string;
    centerX: number;
    centerY: number;
    startAngle: number;
    startRotation: number;
    pointerId: number;
  } | null>(null);
  const rotationStartNodesRef = useRef<CanvasNode[] | null>(null);

  /* --------------------- path editing state --------------------- */
  /** Fresh resolutions of every path node, refreshed each render. */
  const resolvedByIdRef = useRef<Map<string, ResolvedPath>>(new Map());
  /** In-progress edit of one endpoint / waypoint / control point / label. */
  const pathGesture = useRef<PathGesture | null>(null);
  /** Press info for a path body (a click-without-drag inserts a bend point). */
  const pathBodyPressRef = useRef<{ nodeId: string; wasSelected: boolean; world: Point } | null>(null);

  /* ---------------------------- history --------------------------- */
  // `history` is a stack of committed node snapshots; its last entry is always
  // the state currently displayed. `historyIndex` points at that entry.
  // History lives in refs (not state) so committing never triggers a re-render
  // pattern change and drag/resize frames can bypass it.
  const nodesRef = useRef<CanvasNode[]>(nodes);
  nodesRef.current = nodes;
  const historyRef = useRef<History<CanvasNode[]>>(emptyHistory<CanvasNode[]>());
  // Node state at the start of the in-progress drag/resize (one commit per gesture).
  const dragStartNodesRef = useRef<CanvasNode[] | null>(null);
  // Coalesce a run of keystrokes/sliders in the same target into one history entry.
  const lastTextEditRef = useRef<{ id: string; at: number; stamp: number } | null>(null);

  /** Apply nodes without touching history (used for drag/resize frames). */
  const applyNodesRaw = useCallback(
    (nextNodes: CanvasNode[]) => {
      nodesRef.current = nextNodes;
      onUpdate(prev => ({ ...prev, nodes: nextNodes, updatedAt: new Date().toISOString() }));
    },
    [onUpdate],
  );

  /** Commit one history entry transitioning `previous` → `next`. */
  const recordTransition = useCallback((previous: CanvasNode[], next: CanvasNode[]) => {
    historyRef.current = commitHistory(historyRef.current, previous, next, MAX_HISTORY);
  }, []);

  // Undo: step back one committed state.
  const undo = useCallback(() => {
    const next = undoHistory(historyRef.current);
    if (next === historyRef.current) return;
    historyRef.current = next;
    applyNodesRaw(next.stack[next.index]);
  }, [applyNodesRaw]);

  // Redo: step forward one committed state.
  const redo = useCallback(() => {
    const next = redoHistory(historyRef.current);
    if (next === historyRef.current) return;
    historyRef.current = next;
    applyNodesRaw(next.stack[next.index]);
  }, [applyNodesRaw]);

  // Clear selection if all selected nodes disappear.
  useEffect(() => {
    if (selectedNodeIds.size > 0 && !nodes.some(n => selectedNodeIds.has(n.id))) setSelectedNodeIds(new Set());
  }, [nodes, selectedNodeIds]);

  // Keep each path node's box aligned with its resolved geometry so selection
  // outlines, marquee hits, snapping and export bounds all stay correct.
  // This is bookkeeping, never a history entry.
  useEffect(() => {
    const byId = new Map(nodes.map(n => [n.id, n]));
    let changed = false;
    const next = nodes.map(n => {
      if (!isPathNode(n)) return n;
      const synced = syncPathBBox(n, resolvePath(n, byId));
      if (synced !== n) changed = true;
      return synced;
    });
    if (changed) applyNodesRaw(next);
  }, [nodes, applyNodesRaw]);

  // Seed the image-URL field whenever a single image node becomes selected.
  const selectedIdsKey = [...selectedNodeIds].sort().join(",");
  useEffect(() => {
    if (selectedNodeIds.size !== 1) return;
    const id = [...selectedNodeIds][0];
    const node = nodesRef.current.find(n => n.id === id);
    if (node?.type === "image") {
      setImageUrlDraft(typeof node.data.src === "string" ? node.data.src : "");
    }
    // Only re-seed when the selection changes, not on every node edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIdsKey]);

  const setViewport = useCallback(
    (next: CanvasViewport | ((prev: CanvasViewport) => CanvasViewport)) => {
      onUpdate(prev => ({
        ...prev,
        viewport: typeof next === "function" ? next(prev.viewport) : next,
        updatedAt: new Date().toISOString(),
      }));
    },
    [onUpdate],
  );

  /** Apply a node change and record it as one undoable history entry. */
  const setNodes = useCallback(
    (next: CanvasNode[] | ((prev: CanvasNode[]) => CanvasNode[])) => {
      const prev = nodesRef.current;
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved === prev) return;
      recordTransition(prev, resolved);
      applyNodesRaw(resolved);
    },
    [recordTransition, applyNodesRaw],
  );

  /**
   * Apply a node mutation as exactly one history entry while coalescing rapid
   * repeats under the same key (typing runs, slider drags) into the entry
   * opened by the first change of that run.
   */
  const mutateNodes = useCallback(
    (key: string, apply: (prev: CanvasNode[]) => CanvasNode[]) => {
      const prev = nodesRef.current;
      const resolved = apply(prev);
      if (resolved === prev) return;
      const now = Date.now();
      const last = lastTextEditRef.current;
      const continuing =
        last !== null &&
        last.id === key &&
        now - last.at < EDIT_COALESCE_MS &&
        last.stamp === historyRef.current.stack.length;
      if (continuing) {
        applyNodesRaw(resolved);
      } else {
        recordTransition(prev, resolved);
        applyNodesRaw(resolved);
      }
      lastTextEditRef.current = { id: key, at: now, stamp: historyRef.current.stack.length };
    },
    [applyNodesRaw, recordTransition],
  );

  /**
   * Client coordinates of the surface's *content* origin (its scroll position
   * subtracted). Panning never scrolls the surface — it moves the viewport
   * transform — but focus-scrolling (e.g. editing a label input) can nudge
   * `scrollLeft/scrollTop`, so every conversion must subtract them or drags
   * compute offsets against a shifted origin.
   */
  const surfaceOrigin = () => {
    const el = surfaceRef.current;
    const rect = el?.getBoundingClientRect();
    return {
      left: (rect?.left ?? 0) - (el?.scrollLeft ?? 0),
      top: (rect?.top ?? 0) - (el?.scrollTop ?? 0),
    };
  };

  const clientToWorld = useCallback((clientX: number, clientY: number) => {
    const { left, top } = surfaceOrigin();
    const vp = vpRef.current;
    return screenToWorld(vp, clientX - left, clientY - top);
  }, []);

  // The surface is an overflow container whose content moves via the viewport
  // transform — it must never actually scroll (focus-driven scroll-into-view,
  // e.g. while editing a label, could otherwise shift the world visually
  // while every coordinate calculation still assumes scroll offset 0).
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const reset = () => {
      if (el.scrollLeft !== 0 || el.scrollTop !== 0) el.scrollTo(0, 0);
    };
    reset();
    el.addEventListener("scroll", reset, { passive: true });
    return () => el.removeEventListener("scroll", reset);
  }, []);

  /* ----------------------------- zoom ----------------------------- */

  const zoomAt = useCallback(
    (clientX: number, clientY: number, factor: number) => {
      const { left: baseX, top: baseY } = surfaceOrigin();
      setViewport(prev => {
        const wx = (clientX - baseX - prev.x) / prev.zoom;
        const wy = (clientY - baseY - prev.y) / prev.zoom;
        const zoom = clampZoom(prev.zoom * factor);
        return { zoom, x: clientX - baseX - wx * zoom, y: clientY - baseY - wy * zoom };
      });
    },
    [],
  );

  const zoomByButton = useCallback(
    (factor: number) => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      const cx = (rect?.left ?? 0) + (rect?.width ?? 0) / 2;
      const cy = (rect?.top ?? 0) + (rect?.height ?? 0) / 2;
      zoomAt(cx, cy, factor);
    },
    [zoomAt],
  );

  const resetView = useCallback(() => {
    setViewport({ x: 0, y: 0, zoom: DEFAULT_ZOOM });
  }, [setViewport]);

  // Pan / zoom / pinch constants.
  const PINCH_ZOOM_SPEED = 0.01;
  const WHEEL_ZOOM_SPEED = 0.0015;
  const PAN_SPEED = 1;
  const MOUSE_WHEEL_MIN = 100; // pixel deltas this large are treated as mouse-wheel

  /** Heuristic: true when this wheel event is a two-finger trackpad slide,
   *  not a physical mouse wheel and not a pinch. */
  function isTwoFingerPan(event: WheelEvent): boolean {
    if (event.ctrlKey || event.metaKey) return false; // pinch → handled below
    if (event.deltaMode !== 0 /* DOM_DELTA_PIXEL */) return false; // line/page mode → zoom
    if (event.deltaX !== 0) return true; // horizontal component → trackpad slide
    // pixel-mode vertical: non-integer or < MOUSE_WHEEL_MIN → trackpad; else mouse wheel
    return !Number.isInteger(event.deltaY) || Math.abs(event.deltaY) < MOUSE_WHEEL_MIN;
  }

  // Native, non-passive wheel listener so preventDefault works.
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault(); // stop browser page-zoom / scroll

      // 1️⃣ Pinch (Ctrl/Cmd + wheel) → zoom at cursor
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * PINCH_ZOOM_SPEED);
        zoomAt(event.clientX, event.clientY, factor);
        return;
      }

      // 2️⃣ Two-finger slide → pan canvas in that direction
      if (isTwoFingerPan(event)) {
        setViewport(prev => ({
          ...prev,
          x: prev.x + event.deltaX * PAN_SPEED,
          y: prev.y + event.deltaY * PAN_SPEED,
        }));
        return;
      }

      // 3️⃣ Classic mouse wheel → zoom at cursor (preserve current UX)
      const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_SPEED);
      zoomAt(event.clientX, event.clientY, factor);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Track the surface size so the minimap can map world ↔ screen accurately.
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const update = () => setSurfaceSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /* ------------------------------ pan ----------------------------- */

  const panState = useRef<{ startX: number; startY: number; origX: number; origY: number; pointerId: number } | null>(null);
  // Surface-relative origin of an in-progress marquee (Shift+drag on empty canvas).
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null);
  // Timestamp of the last tool placement, so a double-click doesn't also add a note.
  const lastToolPlacementRef = useRef(0);

  /** Client coordinates → coordinates relative to the surface element. */
  const surfacePoint = (clientX: number, clientY: number) => {
    const { left, top } = surfaceOrigin();
    return { x: clientX - left, y: clientY - top };
  };

  /** Pointer capture can fail if the pointer already ended; never let it break a gesture. */
  const safeCapture = (el: Element, pointerId: number) => {
    try { (el as HTMLElement).setPointerCapture(pointerId); } catch { /* pointer no longer active */ }
  };

  const onSurfacePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // Only start gestures from empty background, primary button.
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    const onBackground = event.target === event.currentTarget || target.classList.contains("canvas-grid");
    if (!onBackground) return;

    setEditingNodeId(null);

    // A shape/text/path tool is armed: the next background press starts it.
    if (activeTool !== "select") {
      event.preventDefault();
      const { x, y } = clientToWorld(event.clientX, event.clientY);
      if (isPathDrawTool(activeTool)) {
        beginDraw(event, { x, y });
        return;
      }
      createNodeAt(activeTool as CanvasNodeType, x, y);
      lastToolPlacementRef.current = Date.now();
      setActiveTool("select");
      return;
    }

    setSelectedNodeIds(new Set());
    setEditingLabelId(null);
    const start = surfacePoint(event.clientX, event.clientY);

    // Shift+drag on empty canvas draws a marquee; plain drag pans.
    if (event.shiftKey) {
      marqueeStartRef.current = start;
      setMarquee({ start, end: null });
      safeCapture(event.currentTarget, event.pointerId);
      return;
    }

    const vp = vpRef.current;
    panState.current = { startX: event.clientX, startY: event.clientY, origX: vp.x, origY: vp.y, pointerId: event.pointerId };
    setPanning(true);
    safeCapture(event.currentTarget, event.pointerId);
  };

  const onSurfacePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pathGesture.current) {
      handlePathGestureMove(event);
      return;
    }
    if (marqueeStartRef.current) {
      setMarquee({ start: marqueeStartRef.current, end: surfacePoint(event.clientX, event.clientY) });
      return;
    }
    if (drawRef.current) {
      handleDrawMove(event);
      return;
    }
    // Hover feedback while a path tool is armed: reveal attachment anchors.
    if (isPathDrawTool(activeTool)) {
      const target = findAttachTarget(clientToWorld(event.clientX, event.clientY));
      setHoveredShape(target?.nodeId ?? null);
      return;
    }
    if (hoveredShapeIdRef.current) setHoveredShape(null);
    const pan = panState.current;
    if (!pan) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    setViewport(prev => ({ ...prev, x: pan.origX + dx, y: pan.origY + dy }));
  };

  /** End a pan, marquee, handle or path-draw gesture on pointer-up/cancel. */
  const endSurfaceGesture = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pathGesture.current) {
      handlePathGestureEnd(event);
      return;
    }
    if (drawRef.current) {
      finishDraw(event);
      return;
    }
    const marqueeStart = marqueeStartRef.current;
    if (marqueeStart) {
      marqueeStartRef.current = null;
      const end = surfacePoint(event.clientX, event.clientY);
      setMarquee({ start: { x: 0, y: 0 }, end: null });
      const left = Math.min(marqueeStart.x, end.x);
      const top = Math.min(marqueeStart.y, end.y);
      const right = Math.max(marqueeStart.x, end.x);
      const bottom = Math.max(marqueeStart.y, end.y);
      if (right - left > 2 && bottom - top > 2) {
        const vp = vpRef.current;
        const ids = nodesRef.current
          .filter(n => n.visible !== false)
          .filter(n => {
            const sx = n.x * vp.zoom + vp.x;
            const sy = n.y * vp.zoom + vp.y;
            const sw = n.width * vp.zoom;
            const sh = n.height * vp.zoom;
            return !(sx + sw < left || sx > right || sy + sh < top || sy > bottom);
          })
          .map(n => n.id);
        setSelectedNodeIds(new Set(ids));
      }
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
      return;
    }

    if (!panState.current) return;
    panState.current = null;
    setPanning(false);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
  };

  /* ------------------------- node creation ------------------------ */

  const nextZIndex = useCallback(
    () => nodesRef.current.reduce((max, n) => Math.max(max, n.z_index), 0) + 1,
    [],
  );

  const createNodeAt = useCallback(
    (type: CanvasNodeType, worldX: number, worldY: number) => {
      const size = NODE_DEFAULT_SIZE[type] ?? { width: 200, height: 160 };
      const node = createNodeOfType(type, worldX - size.width / 2, worldY - size.height / 2, {
        z_index: nextZIndex(),
      });
      setNodes(prev => [...prev, node]);
      setSelectedNodeIds(new Set([node.id]));
      return node;
    },
    [nextZIndex, setNodes],
  );

  const addNoteAt = useCallback(
    (worldX: number, worldY: number) => {
      createNodeAt("note", worldX, worldY);
    },
    [createNodeAt],
  );

  /* --------------------- path drawing gestures --------------------- */

  const isPathDrawTool = (tool: ToolId): tool is PathDrawTool =>
    typeof tool === "string" && tool in PATH_DRAW_TOOLS;

  type AttachTarget = { nodeId: string; anchor: Anchor; position: Point } | null;

  type DrawState = {
    tool: PathDrawTool;
    pointerId: number;
    /** Pointer position (surface px) at press — click vs. drag test. */
    startSurface: Point;
    startWorld: Point;
    startPoint: Point;
    startAttach: AttachTarget;
    current: Point;
    target: AttachTarget;
    /** Extra vertices collected by the freeform tool. */
    points: Point[];
    moved: boolean;
  };

  const drawRef = useRef<DrawState | null>(null);
  const [drawPreview, setDrawPreview] = useState<DrawState | null>(null);
  /** Connectable node the pointer is currently hovering while a path tool is armed. */
  const [hoveredShapeId, setHoveredShapeId] = useState<string | null>(null);
  const hoveredShapeIdRef = useRef<string | null>(null);

  /**
   * Resolve the shape the pointer should attach to: a shape containing the
   * point wins (topmost), otherwise the nearest side anchor within reach.
   */
  const findAttachTarget = (world: Point, excludeId?: string): AttachTarget => {
    const threshold = ATTACH_SNAP_PX / vpRef.current.zoom;
    let inside: AttachTarget = null;
    let insideZ = -Infinity;
    let near: AttachTarget = null;
    let nearDist = Number.POSITIVE_INFINITY;
    for (const n of nodesRef.current) {
      if (n.id === excludeId || n.visible === false || n.locked) continue;
      if (!isConnectableNode(n)) continue;
      const hit = attachmentAt(n, world, threshold);
      if (!hit) continue;
      const target: AttachTarget = {
        nodeId: n.id,
        anchor: hit.anchor,
        position: anchorToWorld(nodeBox(n), hit.anchor, n.rotation),
      };
      if (pointInsideShape(shapeKindForNodeType(n.type), nodeBox(n), world, n.rotation)) {
        if (n.z_index >= insideZ) {
          insideZ = n.z_index;
          inside = target;
        }
      } else if (hit.distance < nearDist) {
        nearDist = hit.distance;
        near = target;
      }
    }
    return inside ?? near;
  };

  const setHoveredShape = (id: string | null) => {
    if (hoveredShapeIdRef.current === id) return;
    hoveredShapeIdRef.current = id;
    setHoveredShapeId(id);
  };

  /** Start a draw gesture (armed path tool, from background, a shape or a handle). */
  const beginDraw = (event: React.PointerEvent, world: Point, explicit?: AttachTarget) => {
    const tool = activeTool;
    if (!isPathDrawTool(tool)) return;
    const startAttach = explicit ?? findAttachTarget(world);
    const startSurface = surfacePoint(event.clientX, event.clientY);
    const state: DrawState = {
      tool,
      pointerId: event.pointerId,
      startSurface,
      startWorld: world,
      startPoint: startAttach ? startAttach.position : world,
      startAttach,
      current: world,
      target: null,
      points: [],
      moved: false,
    };
    drawRef.current = state;
    setDrawPreview({ ...state });
    if (surfaceRef.current) safeCapture(surfaceRef.current, event.pointerId);
  };

  const handleDrawMove = (event: React.PointerEvent) => {
    const draw = drawRef.current;
    if (!draw) return;
    const world = clientToWorld(event.clientX, event.clientY);
    const surface = surfacePoint(event.clientX, event.clientY);
    if (Math.hypot(surface.x - draw.startSurface.x, surface.y - draw.startSurface.y) > 4) {
      draw.moved = true;
    }
    draw.target = findAttachTarget(world, draw.startAttach?.nodeId);
    if (draw.tool === "freeform" && draw.moved) {
      const anchor = draw.points.length ? draw.points[draw.points.length - 1] : draw.startPoint;
      if (distance(anchor, world) * vpRef.current.zoom > MIN_DRAW_DISTANCE) {
        draw.points.push(world);
      }
      draw.current = world;
    } else {
      draw.current = world;
    }
    setDrawPreview({ ...draw });
  };

  /** Build a path node from a finished gesture and commit it (one history entry). */
  const createPathNode = (
    tool: PathDrawTool,
    start: Point,
    startAttach: AttachTarget,
    end: Point,
    endAttach: AttachTarget,
    extra: Point[],
  ): CanvasNode => {
    const cfg = PATH_DRAW_TOOLS[tool];
    const data: ConnectorData = {
      routing: cfg.routing,
      points: extra,
      source: startAttach
        ? { nodeId: startAttach.nodeId, anchor: startAttach.anchor, position: startAttach.position }
        : { nodeId: null, anchor: null, position: start },
      target: endAttach
        ? { nodeId: endAttach.nodeId, anchor: endAttach.anchor, position: endAttach.position }
        : { nodeId: null, anchor: null, position: end },
      style: defaultStyle(),
      arrows: defaultArrows(cfg.endArrow),
      elbowDirection: "h",
      smooth: false,
    };
    const blank = createNodeOfType(cfg.nodeType, 0, 0, { z_index: nextZIndex(), color: "gray" });
    const node = withConnectorData(blank, data);
    const byId = new Map(nodesRef.current.map(n => [n.id, n]));
    byId.set(node.id, node);
    return syncPathBBox(node, resolvePath(node, byId));
  };

  const finishDraw = (event: React.PointerEvent) => {
    const draw = drawRef.current;
    if (!draw) return;
    drawRef.current = null;
    setDrawPreview(null);
    setHoveredShape(null);
    if (surfaceRef.current) {
      try { surfaceRef.current.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    }

    const world = clientToWorld(event.clientX, event.clientY);
    const target = draw.target ?? findAttachTarget(world, draw.startAttach?.nodeId);

    let start = draw.startPoint;
    let startAttach = draw.startAttach;
    let end: Point;
    let endAttach: AttachTarget = null;
    let extra: Point[] = [];

    if (draw.moved) {
      end = target ? target.position : world;
      endAttach = target;
      extra = draw.tool === "freeform" ? draw.points : [];
    } else {
      // Plain click: place a default-length segment centred on the press.
      const size = NODE_DEFAULT_SIZE.line;
      start = { x: draw.startPoint.x - size.width / 2, y: draw.startPoint.y };
      end = { x: start.x + size.width, y: start.y };
      startAttach = null;
      endAttach = null;
      extra = [];
    }

    const node = createPathNode(draw.tool, start, startAttach, end, endAttach, extra);
    setNodes(prev => [...prev, node]);
    setSelectedNodeIds(new Set([node.id]));
  };

  /* ---------------------- path handle gestures ---------------------- */

  /** World → stored (pre-rotation) coordinates for a path's render frame. */
  const toRawPoint = (raw: ResolvedPath["raw"], p: Point): Point =>
    raw.rotation && raw.center ? unrotateAround(p, raw.center, raw.rotation) : p;

  const beginPathHandle = (
    event: React.PointerEvent,
    node: CanvasNode,
    kind: PathGesture["kind"],
    index: number,
    side: "source" | "target" | null,
  ) => {
    if (event.button !== 0) return;
    const resolved = resolvedByIdRef.current.get(node.id);
    if (!resolved) return;
    event.stopPropagation();
    setEditingNodeId(null);
    setEditingLabelId(null);

    const before = nodesRef.current;
    let raw = resolved.raw;
    let controls = resolved.controlOffsets.map(seg => seg.map(p => ({ ...p })));
    if (kind !== "label" && node.rotation && raw.center) {
      // Baking keeps handle edits in plain world coordinates for this gesture.
      const pivot = raw.center;
      const deg = raw.rotation;
      const rp = (p: Point): Point => rotateAround(p, pivot, deg);
      const baked = bakePathRotation(node, resolved);
      applyNodesRaw(before.map(n => (n.id === node.id ? baked : n)));
      raw = {
        start: rp(raw.start),
        end: rp(raw.end),
        waypoints: raw.waypoints.map(rp),
        rotation: 0,
        center: null,
      };
      controls = controls.map(seg => seg.map(p => rotateVector(p, deg)));
    }

    const world = clientToWorld(event.clientX, event.clientY);
    pathGesture.current = {
      kind,
      nodeId: node.id,
      index,
      side,
      startSurface: surfacePoint(event.clientX, event.clientY),
      startPointer: toRawPoint(raw, world),
      raw,
      controlOffsets: controls,
      labelOffset: resolved.data.label
        ? { x: resolved.data.label.offsetX, y: resolved.data.label.offsetY }
        : { x: 0, y: 0 },
      labelPoint: resolved.labelPoint,
      startNodes: before,
      wasSelected: selectedNodeIds.has(node.id),
      moved: false,
      pointerId: event.pointerId,
    };
    if (!selectedNodeIds.has(node.id)) setSelectedNodeIds(new Set([node.id]));
    if (surfaceRef.current) safeCapture(surfaceRef.current, event.pointerId);
  };

  const handlePathGestureMove = (event: React.PointerEvent) => {
    const g = pathGesture.current;
    if (!g) return;
    const world = clientToWorld(event.clientX, event.clientY);
    const surface = surfacePoint(event.clientX, event.clientY);
    if (Math.hypot(surface.x - g.startSurface.x, surface.y - g.startSurface.y) > 3) g.moved = true;

    const raw = g.raw;
    if (!raw) return;
    const now = toRawPoint(raw, world);

    // Label drags offset the label from its anchor point along the path.
    if (g.kind === "label") {
      applyNodesRaw(
        nodesRef.current.map(n => {
          if (n.id !== g.nodeId) return n;
          const data = getConnectorData(n);
          if (!data.label) return n;
          return withConnectorData(n, {
            ...data,
            label: {
              ...data.label,
              offsetX: world.x - g.labelPoint.x,
              offsetY: world.y - g.labelPoint.y,
            },
          });
        }),
      );
      return;
    }

    if (g.kind === "body") {
      const dx = now.x - g.startPointer.x;
      const dy = now.y - g.startPointer.y;
      applyNodesRaw(
        nodesRef.current.map(n =>
          n.id === g.nodeId ? translatePathData(n, dx, dy) : n,
        ),
      );
      return;
    }

    // Endpoints re-attach when released over a connectable shape.
    const current = nodesRef.current.find(n => n.id === g.nodeId);
    const currentData = current ? getConnectorData(current) : null;
    const exclude =
      g.side === "source"
        ? currentData?.target?.nodeId ?? undefined
        : currentData?.source?.nodeId ?? undefined;
    const target = g.kind === "endpoint" && g.side ? findAttachTarget(world, exclude) : null;

    applyNodesRaw(
      nodesRef.current.map(n => {
        if (n.id !== g.nodeId) return n;
        const data = getConnectorData(n);

        if (g.kind === "endpoint" && g.side) {
          const endpoint: ConnectorEndpoint = target
            ? { nodeId: target.nodeId, anchor: target.anchor, position: target.position }
            : { nodeId: null, anchor: null, position: now };
          return withConnectorData(n, { ...data, [g.side]: endpoint });
        }

        if (g.kind === "waypoint") {
          return withConnectorData(n, {
            ...data,
            points: data.points.map((p, i) => (i === g.index ? now : p)),
          });
        }

        if (g.kind === "control") {
          const offsets = g.controlOffsets.map(seg => seg.map(p => ({ ...p })));
          const segIndex = Math.floor(g.index / 2);
          const which = g.index % 2;
          const chain = [raw.start, ...raw.waypoints, raw.end];
          const anchorPoint = which === 0 ? chain[segIndex] : chain[segIndex + 1];
          if (anchorPoint && offsets[segIndex]) {
            offsets[segIndex][which] = { x: now.x - anchorPoint.x, y: now.y - anchorPoint.y };
          }
          return withConnectorData(n, { ...data, controls: offsets.flat() });
        }

        return n;
      }),
    );
  };

  /** Commit one history entry for a finished handle gesture. */
  const handlePathGestureEnd = (event: React.PointerEvent) => {
    const g = pathGesture.current;
    if (!g) return;
    pathGesture.current = null;
    if (surfaceRef.current) {
      try { surfaceRef.current.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    }
    // `startNodes` predates both the gesture and any rotation bake, so the
    // whole interaction lands in exactly one history entry.
    if (nodesRef.current !== g.startNodes) recordTransition(g.startNodes, nodesRef.current);
  };

  /**
   * Insert a bend point on the anchor interval that contains `world`.
   * `boundaries` maps each anchor to its nearest sample, so this works for
   * straight, curved, elbow and freeform routings alike.
   */
  const insertWaypointAt = (nodeId: string, world: Point) => {
    const resolved = resolvedByIdRef.current.get(nodeId);
    const node = nodesRef.current.find(n => n.id === nodeId);
    if (!resolved || !node || resolved.boundaries.length < 2) return;
    const nearest = nearestOnPoints(resolved.samples, world);
    let segment = 0;
    for (let i = 0; i < resolved.boundaries.length - 1; i++) {
      if (nearest.index >= resolved.boundaries[i]) segment = i;
    }
    const rawPoint = toRawPoint(resolved.raw, nearest.point);
    updateConnectorData(nodeId, data => {
      const points = [...data.points];
      points.splice(Math.min(segment, points.length), 0, rawPoint);
      return { ...data, points };
    });
  };

  const removeWaypointAt = (event: React.MouseEvent, nodeId: string, index: number) => {
    event.stopPropagation();
    updateConnectorData(nodeId, data => ({
      ...data,
      points: data.points.filter((_, i) => i !== index),
    }));
  };

  /* ------------------------- connector labels ------------------------- */

  const beginLabelEdit = (node: CanvasNode) => {
    const data = getConnectorData(node);
    if (!data.label) return;
    setLabelDraft(data.label.text);
    setEditingLabelId(node.id);
  };

  const commitLabelEdit = (nodeId: string) => {
    const draft = labelDraft;
    setEditingLabelId(prev => (prev === nodeId ? null : prev));
    updateConnectorData(nodeId, data => {
      if (!data.label) return data;
      const text = draft.trim();
      return text ? { ...data, label: { ...data.label, text } } : { ...data, label: undefined };
    });
  };


  const onSurfaceDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    // While a drawing tool is armed, double-click must not also drop a note.
    if (activeTool !== "select") return;
    // Guard against the second click of a double-click that placed a shape.
    if (Date.now() - lastToolPlacementRef.current < 350) return;
    if (event.target !== event.currentTarget && !(event.target as HTMLElement).classList.contains("canvas-grid")) return;
    const { x, y } = clientToWorld(event.clientX, event.clientY);
    addNoteAt(x, y);
  };

  /* -------------------------- node drag --------------------------- */

  const nodeDrag = useRef<{ id: string; startX: number; startY: number; origX: number; origY: number; pointerId: number } | null>(null);
  // Offset already applied to path geometry during the current drag.
  const dragAppliedDeltaRef = useRef({ dx: 0, dy: 0 });
  // Nodes (and their original positions) captured at pointer-down so each
  // pointer-move offsets from the origin instead of accumulating drift.
  const dragSelectionSnapshotRef = useRef<CanvasNode[]>([]);

  const onNodePointerDown = (event: React.PointerEvent, node: CanvasNode) => {
    if (event.button !== 0) return;
    if (editingNodeId !== node.id) setEditingNodeId(null);
    const target = event.target as HTMLElement;
    if (target.tagName === "TEXTAREA" || target.closest("button")) return;
    event.stopPropagation();

    // Armed path tool: pressing a shape starts a connector from it (before the
    // locked/drag logic, so locked shapes are still valid connection targets).
    if (isPathDrawTool(activeTool)) {
      const world = clientToWorld(event.clientX, event.clientY);
      if (isPathNode(node)) {
        beginDraw(event, world);
        return;
      }
      const hit = attachmentAt(node, world, ATTACH_SNAP_PX / vpRef.current.zoom);
      beginDraw(
        event,
        world,
        hit
          ? {
              nodeId: node.id,
              anchor: hit.anchor,
              position: anchorToWorld(nodeBox(node), hit.anchor, node.rotation),
            }
          : undefined,
      );
      return;
    }
    const isShift = event.shiftKey;
    const isCtrl = event.metaKey || event.ctrlKey;
    // If node is locked, don't start drag/resize but still handle selection.
    if (node.locked) {
      const ids = groupMemberIds(nodes, node);
      if (isShift || isCtrl) {
        setSelectedNodeIds(prev => {
          const newSet = new Set(prev);
          const allPresent = ids.every(id => newSet.has(id));
          ids.forEach(id => (allPresent ? newSet.delete(id) : newSet.add(id)));
          return newSet;
        });
      } else {
        setSelectedNodeIds(new Set(ids));
      }
      return;
    }
    // Determine if the pointer landed on a resize handle: check the pointer's
    // position relative to the node's border box in screen space.
    const vp = vpRef.current;
    const screenNodeX = node.x * vp.zoom + vp.x;
    const screenNodeY = node.y * vp.zoom + vp.y;
    const screenNodeW = node.width * vp.zoom;
    const screenNodeH = node.height * vp.zoom;
    const { left, top } = surfaceOrigin();
    const ptrRelX = event.clientX - left - screenNodeX;
    const ptrRelY = event.clientY - top - screenNodeY;
    const nearX = HANDLE_SIZE; // px hit target
    let handle: ResizeHandle | null = null;
    if (ptrRelX < nearX && ptrRelY < nearX) handle = "tl";
    else if (ptrRelX >= screenNodeW - nearX && ptrRelY < nearX) handle = "tr";
    else if (ptrRelX < nearX && ptrRelY >= screenNodeH - nearX) handle = "bl";
    else if (ptrRelX >= screenNodeW - nearX && ptrRelY >= screenNodeH - nearX) handle = "br";
    else if (Math.abs(ptrRelX - screenNodeW / 2) < nearX && ptrRelY < nearX) handle = "tc";
    else if (Math.abs(ptrRelX - screenNodeW / 2) < nearX && ptrRelY >= screenNodeH - nearX) handle = "bc";
    else if (ptrRelX < nearX && Math.abs(ptrRelY - screenNodeH / 2) < nearX) handle = "ml";
    else if (ptrRelX >= screenNodeW - nearX && Math.abs(ptrRelY - screenNodeH / 2) < nearX) handle = "mr";
    // Path nodes have no resize frame: their geometry is edited via handles.
    if (isPathNode(node)) handle = null;

    // Remember the press so a click-without-drag on a selected path can insert
    // a bend point instead of doing nothing.
    pathBodyPressRef.current = isPathNode(node)
      ? {
          nodeId: node.id,
          wasSelected: selectedNodeIds.has(node.id),
          world: clientToWorld(event.clientX, event.clientY),
        }
      : null;

    const startDrag = () => {
      dragStartNodesRef.current = nodesRef.current;
      dragAppliedDeltaRef.current = { dx: 0, dy: 0 };
      nodeDrag.current = { id: node.id, startX: event.clientX, startY: event.clientY, origX: node.x, origY: node.y, pointerId: event.pointerId };
      setDraggingNodeId(node.id);
      safeCapture(event.currentTarget, event.pointerId);
    };

    if (handle) {
      // Resizing: only the single pressed node participates.
      setResizeStartNode(node);
      setResizeStartDimensions({ width: node.width, height: node.height });
      setResizeHandle(handle);
      setSelectedNodeIds(new Set([node.id]));
      dragStartNodesRef.current = nodesRef.current;
      nodeDrag.current = { id: node.id, startX: event.clientX, startY: event.clientY, origX: node.x, origY: node.y, pointerId: event.pointerId };
      setDraggingNodeId(node.id);
      safeCapture(event.currentTarget, event.pointerId);
      return;
    }

    // Normal: Shift/Ctrl toggles selection; otherwise replace the set. A node
    // inside a group selects (or toggles) the whole group. Resolve the resulting
    // selection synchronously so the drag snapshot is accurate.
    const ids = groupMemberIds(nodes, node);
    let nextSelected: Set<string>;
    if (isShift || isCtrl) {
      nextSelected = new Set(selectedNodeIds);
      const allPresent = ids.every(id => nextSelected.has(id));
      if (allPresent) {
        ids.forEach(id => nextSelected.delete(id));
        setSelectedNodeIds(nextSelected);
        return; // pressing an already-selected group with a modifier deselects it
      }
      ids.forEach(id => nextSelected.add(id));
    } else {
      nextSelected = new Set(ids);
    }
    setSelectedNodeIds(nextSelected);
    // Locked members stay put; only unlocked nodes follow the drag.
    const selectedNodes = nodes.filter(n => nextSelected.has(n.id) && !n.locked);
    dragSelectionSnapshotRef.current = selectedNodes;
    startDrag();
  };

  const onNodePointerMove = (event: React.PointerEvent) => {
    const drag = nodeDrag.current;
    if (!drag) return;
    const zoom = vpRef.current.zoom;
    // If resizing, grow/shrink from the anchored edge opposite the handle.
    if (resizeHandle !== null && resizeStartNode) {
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      const startW = resizeStartDimensions.width;
      const startH = resizeStartDimensions.height;
      const fromLeft = resizeHandle === "tl" || resizeHandle === "ml" || resizeHandle === "bl";
      const fromTop = resizeHandle === "tl" || resizeHandle === "tc" || resizeHandle === "tr";

      let newW = fromLeft ? startW - dx : startW + dx;
      let newH = fromTop ? startH - dy : startH + dy;

      // Shift keeps the original aspect ratio.
      if (event.shiftKey && startH > 0) {
        const aspectRatio = startW / startH;
        if (newW / newH > aspectRatio) newH = newW / aspectRatio;
        else newW = newH * aspectRatio;
      }
      newW = Math.min(MAX_NODE_DIMENSION, Math.max(MIN_NODE_WIDTH, newW));
      newH = Math.min(MAX_NODE_DIMENSION, Math.max(MIN_NODE_HEIGHT, newH));

      const x = fromLeft ? resizeStartNode.x + (startW - newW) : resizeStartNode.x;
      const y = fromTop ? resizeStartNode.y + (startH - newH) : resizeStartNode.y;

      // Transient update: one history entry is committed in endNodeDrag.
      // `resizeStartNode` stays the immutable drag-start record, so repeated
      // moves keep computing from the original geometry (no drift).
      applyNodesRaw(nodesRef.current.map(n =>
        n.id === resizeStartNode.id ? { ...n, x, y, width: newW, height: newH } : n,
      ));
      return;
    }
    // Regular multi-node drag: offset every selected node from its drag-start
    // position (no accumulation from previous frames). History is committed in
    // endNodeDrag. Snap to nearby objects/grid unless Alt is held.
    const snapshot = dragSelectionSnapshotRef.current;
    if (snapshot.length === 0) return;
    let dx = (event.clientX - drag.startX) / zoom;
    let dy = (event.clientY - drag.startY) / zoom;
    let nextGuides = EMPTY_GUIDES;
    if (snapEnabled && !event.altKey) {
      const snapped = computeSnap(drag.id, snapshot, nodesRef.current, dx, dy, zoom);
      dx = snapped.dx;
      dy = snapped.dy;
      nextGuides = snapped.guides;
    }
    setGuides(nextGuides);
    const origin = new Map(snapshot.map(n => [n.id, { x: n.x, y: n.y }]));
    // Path nodes translate their stored geometry, so apply the *step* between
    // frames rather than an absolute offset (shapes stay absolute).
    const applied = dragAppliedDeltaRef.current;
    const stepX = dx - applied.dx;
    const stepY = dy - applied.dy;
    const fullyAttached = new Set(
      snapshot.filter(n => isPathNode(n) && isFullyAttachedPath(n)).map(n => n.id),
    );
    applyNodesRaw(nodesRef.current.map(n => {
      const o = origin.get(n.id);
      if (!o) return n;
      if (isPathNode(n)) {
        if (fullyAttached.has(n.id) || (stepX === 0 && stepY === 0)) return n;
        return translatePathData(n, stepX, stepY);
      }
      return { ...n, x: o.x + dx, y: o.y + dy };
    }));
    dragAppliedDeltaRef.current = { dx, dy };
  };

  const resizeHandleCursor = (handle: ResizeHandle): string => {
    const cursors: Record<ResizeHandle, string> = {
      tl: "nwse-resize", tc: "ns-resize", tr: "nesw-resize",
      ml: "ew-resize", mr: "ew-resize",
      bl: "nwse-resize", bc: "ns-resize", br: "nesw-resize",
    };
    return cursors[handle] || "default";
  };

  const endNodeDrag = (event: React.PointerEvent) => {
    const drag = nodeDrag.current;
    if (!drag) return;
    const hadResize = resizeHandle !== null;
    const moved = event.clientX !== drag.startX || event.clientY !== drag.startY;
    // Commit a single history entry for the whole gesture (or nothing on a click).
    if ((moved || hadResize) && dragStartNodesRef.current && dragStartNodesRef.current !== nodesRef.current) {
      recordTransition(dragStartNodesRef.current, nodesRef.current);
    }
    dragStartNodesRef.current = null;
    nodeDrag.current = null;
    dragAppliedDeltaRef.current = { dx: 0, dy: 0 };
    setResizeHandle(null);
    dragSelectionSnapshotRef.current = [];
    setGuides(EMPTY_GUIDES);
    setResizeStartNode(null);
    setResizeStartDimensions({ width: 200, height: 160 });
    setDraggingNodeId(null);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    // After resize, ensure selection remains on the resized node.
    if (hadResize && resizeStartNode) {
      setSelectedNodeIds(new Set([resizeStartNode.id]));
    }
    // A click-without-drag on an already-selected path adds a bend point.
    const press = pathBodyPressRef.current;
    pathBodyPressRef.current = null;
    if (press && !moved && !hadResize && press.wasSelected) {
      insertWaypointAt(press.nodeId, press.world);
    }
  };

  /** Double-click a node to enter inline text editing (notes, text and shapes). */
  const onNodeDoubleClick = (event: React.MouseEvent<HTMLDivElement>, node: CanvasNode) => {
    if (node.locked) return;
    const textarea = event.currentTarget.querySelector("textarea");
    if (!textarea) return;
    event.stopPropagation();
    setEditingNodeId(node.id);
    textarea.focus();
  };

  /* --------------------------- rotation --------------------------- */

  const onRotateHandlePointerDown = (event: React.PointerEvent<HTMLDivElement>, node: CanvasNode) => {
    if (event.button !== 0 || node.locked) return;
    event.stopPropagation();
    setEditingNodeId(null);
    const center = nodeCenter(node);
    const pointer = clientToWorld(event.clientX, event.clientY);
    rotationStartNodesRef.current = nodesRef.current;
    rotationDrag.current = {
      id: node.id,
      centerX: center.x,
      centerY: center.y,
      startAngle: Math.atan2(pointer.y - center.y, pointer.x - center.x),
      startRotation: node.rotation,
      pointerId: event.pointerId,
    };
    safeCapture(event.currentTarget, event.pointerId);
  };

  const onRotateHandlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = rotationDrag.current;
    if (!gesture) return;
    const pointer = clientToWorld(event.clientX, event.clientY);
    const angle = Math.atan2(pointer.y - gesture.centerY, pointer.x - gesture.centerX);
    let degrees = gesture.startRotation + ((angle - gesture.startAngle) * 180) / Math.PI;
    if (event.shiftKey) degrees = Math.round(degrees / 15) * 15; // 15° steps
    degrees = ((degrees % 360) + 360) % 360;
    applyNodesRaw(
      nodesRef.current.map(n => (n.id === gesture.id ? { ...n, rotation: degrees } : n)),
    );
  };

  const onRotateHandlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!rotationDrag.current) return;
    rotationDrag.current = null;
    if (rotationStartNodesRef.current && rotationStartNodesRef.current !== nodesRef.current) {
      recordTransition(rotationStartNodesRef.current, nodesRef.current);
    }
    rotationStartNodesRef.current = null;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
  };

  /* ------------------------- node editing ------------------------- */

  const updateNode = useCallback(
    (id: string, patch: Partial<CanvasNode>) => {
      const keys = Object.keys(patch);
      const isTextOnly = keys.length === 1 && keys[0] === "text";
      if (isTextOnly) {
        // Continuous typing in the same node collapses into one history entry.
        mutateNodes(`text:${id}`, prev => prev.map(n => (n.id === id ? { ...n, ...patch } : n)));
        return;
      }
      setNodes(prev => prev.map(n => (n.id === id ? { ...n, ...patch } : n)));
    },
    [mutateNodes, setNodes],
  );

  /** Rewrite one node's connector payload (used by the properties panel). */
  const updateConnectorData = useCallback(
    (id: string, edit: (data: ConnectorData) => ConnectorData) => {
      mutateNodes(`connector:${id}`, prev =>
        prev.map(n => {
          if (n.id !== id) return n;
          return withConnectorData(n, edit(getConnectorData(n)));
        }),
      );
    },
    [mutateNodes],
  );

  /* ---------------------- node actions ---------------------------- */

  /**
   * Clone nodes with fresh ids. Connections whose two endpoints are both in
   * the copied set follow the clones; connections to nodes outside it keep
   * pointing at the originals.
   */
  const cloneNodes = useCallback((source: CanvasNode[], dx: number, dy: number): CanvasNode[] => {
    const idMap = new Map(source.map(n => [n.id, createId(n.type === "note" ? "note" : n.type)]));
    return source.map(n => {
      const cloned: CanvasNode = {
        ...n,
        id: idMap.get(n.id)!,
        x: n.x + dx,
        y: n.y + dy,
        data: { ...n.data },
      };
      // Shift stored path geometry alongside the node box.
      const shifted = isPathNode(cloned) ? translatePathData(cloned, dx, dy) : cloned;
      return remapPathReferences(shifted, idMap);
    });
  }, []);

  const bringSelectionToFront = useCallback(() => {
    if (selectedNodeIds.size === 0) return;
    const maxZ = nodesRef.current.reduce((max, n) => Math.max(max, n.z_index), 0);
    let offset = 1;
    setNodes(prev => prev.map(n => (selectedNodeIds.has(n.id) ? { ...n, z_index: maxZ + offset++ } : n)));
  }, [selectedNodeIds, setNodes]);

  const sendSelectionToBack = useCallback(() => {
    if (selectedNodeIds.size === 0) return;
    const minZ = nodesRef.current.reduce((min, n) => Math.min(min, n.z_index), 0);
    let offset = selectedNodeIds.size;
    setNodes(prev => prev.map(n => (selectedNodeIds.has(n.id) ? { ...n, z_index: minZ - offset-- } : n)));
  }, [selectedNodeIds, setNodes]);

  const toggleSelectionLock = useCallback(() => {
    if (selectedNodeIds.size === 0) return;
    const anyUnlocked = nodesRef.current.some(n => selectedNodeIds.has(n.id) && !n.locked);
    setNodes(prev => prev.map(n => (selectedNodeIds.has(n.id) ? { ...n, locked: anyUnlocked } : n)));
  }, [selectedNodeIds, setNodes]);

  const toggleSelectionVisibility = useCallback(() => {
    if (selectedNodeIds.size === 0) return;
    const anyVisible = nodesRef.current.some(n => selectedNodeIds.has(n.id) && n.visible !== false);
    setNodes(prev => prev.map(n => (selectedNodeIds.has(n.id) ? { ...n, visible: !anyVisible } : n)));
  }, [selectedNodeIds, setNodes]);

  /* ------------------------ align / distribute -------------------- */

  /** Selected nodes that alignment/distribution may move (locked excluded). */
  const movableSelection = useCallback(
    () =>
      nodesRef.current.filter(
        n => selectedNodeIds.has(n.id) && !n.locked && n.visible !== false,
      ),
    [selectedNodeIds],
  );

  /** Path nodes are stored as geometry, so they shift rather than jump. */
  const moveNodeTo = (n: CanvasNode, x: number, y: number): CanvasNode => {
    const dx = x - n.x;
    const dy = y - n.y;
    if (!dx && !dy) return n;
    if (isPathNode(n)) return translatePathData(n, dx, dy);
    return { ...n, x, y };
  };

  const alignSelection = useCallback(
    (axis: "left" | "centerX" | "right" | "top" | "centerY" | "bottom") => {
      const selection = movableSelection();
      if (selection.length < 2) return;
      const ids = new Set(selection.map(n => n.id));
      const minX = Math.min(...selection.map(n => n.x));
      const maxX = Math.max(...selection.map(n => n.x + n.width));
      const minY = Math.min(...selection.map(n => n.y));
      const maxY = Math.max(...selection.map(n => n.y + n.height));
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      setNodes(prev =>
        prev.map(n => {
          if (!ids.has(n.id)) return n;
          switch (axis) {
            case "left": return moveNodeTo(n, minX, n.y);
            case "right": return moveNodeTo(n, maxX - n.width, n.y);
            case "centerX": return moveNodeTo(n, centerX - n.width / 2, n.y);
            case "top": return moveNodeTo(n, n.x, minY);
            case "bottom": return moveNodeTo(n, n.x, maxY - n.height);
            case "centerY": return moveNodeTo(n, n.x, centerY - n.height / 2);
          }
          return n;
        }),
      );
    },
    [movableSelection, setNodes],
  );

  /** Space ≥3 nodes evenly, keeping the two extremes in place. */
  const distributeSelection = useCallback(
    (axis: "horizontal" | "vertical") => {
      const selection = movableSelection();
      if (selection.length < 3) return;
      const horizontal = axis === "horizontal";
      const sorted = [...selection].sort((a, b) =>
        horizontal
          ? a.x + a.width / 2 - (b.x + b.width / 2)
          : a.y + a.height / 2 - (b.y + b.height / 2),
      );
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const start = horizontal ? first.x : first.y;
      const end = horizontal ? last.x + last.width : last.y + last.height;
      const totalSize = sorted.reduce(
        (sum, n) => sum + (horizontal ? n.width : n.height),
        0,
      );
      const gap = (end - start - totalSize) / (sorted.length - 1);
      const positions = new Map<string, Partial<CanvasNode>>();
      let cursor = start;
      for (const node of sorted) {
        positions.set(node.id, horizontal ? { x: cursor } : { y: cursor });
        cursor += (horizontal ? node.width : node.height) + gap;
      }
      setNodes(prev => {
        let changed = false;
        const next = prev.map(n => {
          const pos = positions.get(n.id);
          if (!pos) return n;
          changed = true;
          return moveNodeTo(n, pos.x ?? n.x, pos.y ?? n.y);
        });
        return changed ? next : prev;
      });
    },
    [movableSelection, setNodes],
  );

  /* --------------------------- grouping --------------------------- */

  const groupSelection = useCallback(() => {
    const selection = nodesRef.current.filter(
      n => selectedNodeIds.has(n.id) && !isPathNode(n) && !n.locked,
    );
    if (selection.length < 2) return;
    const groupId = createId("group");
    const ids = new Set(selection.map(n => n.id));
    setNodes(prev =>
      prev.map(n => (ids.has(n.id) ? { ...n, data: { ...n.data, groupId } } : n)),
    );
  }, [selectedNodeIds, setNodes]);

  const ungroupSelection = useCallback(() => {
    const ids = new Set<string>();
    for (const n of nodesRef.current) {
      if (selectedNodeIds.has(n.id) && typeof n.data.groupId === "string") ids.add(n.id);
    }
    if (ids.size === 0) return;
    setNodes(prev =>
      prev.map(n => {
        if (!ids.has(n.id)) return n;
        const data = { ...n.data };
        delete data.groupId;
        return { ...n, data };
      }),
    );
  }, [selectedNodeIds, setNodes]);

  const connectSelectedNodes = useCallback(() => {
    const selected = nodesRef.current.filter(n => selectedNodeIds.has(n.id) && !isPathNode(n));
    if (selected.length !== 2) return;
    const [from, to] = selected;
    const fromCenter = nodeCenter(from);
    const toCenter = nodeCenter(to);
    const sourceAnchor = facingAnchor(from, toCenter);
    const targetAnchor = facingAnchor(to, fromCenter);
    const blank = createNodeOfType("connector", 0, 0, {
      width: 1,
      height: 1,
      z_index: nextZIndex(),
      color: "gray",
    });
    const data: ConnectorData = {
      routing: "straight",
      points: [],
      source: {
        nodeId: from.id,
        anchor: sourceAnchor,
        position: anchorToWorld(nodeBox(from), sourceAnchor, from.rotation),
      },
      target: {
        nodeId: to.id,
        anchor: targetAnchor,
        position: anchorToWorld(nodeBox(to), targetAnchor, to.rotation),
      },
      style: defaultStyle(),
      arrows: defaultArrows("triangle"),
      elbowDirection: "h",
      smooth: false,
    };
    const connector = withConnectorData(blank, data);
    const byId = new Map(nodesRef.current.map(n => [n.id, n]));
    byId.set(connector.id, connector);
    setNodes(prev => [...prev, syncPathBBox(connector, resolvePath(connector, byId))]);
    setSelectedNodeIds(new Set([connector.id]));
  }, [nextZIndex, selectedNodeIds, setNodes]);

  const applyImageUrl = useCallback(() => {
    const id = [...selectedNodeIds][0];
    if (!id) return;
    const url = imageUrlDraft.trim();
    setNodes(prev => prev.map(n => (n.id === id && n.type === "image" ? { ...n, data: { ...n.data, src: url } } : n)));
  }, [imageUrlDraft, selectedNodeIds, setNodes]);

  /* --------------------------- export ---------------------------- */

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 2600);
  }, []);

  const exportJson = useCallback(() => {
    try {
      downloadCanvasJson(canvas);
      showNotice("Canvas JSON downloaded");
    } catch {
      showNotice("JSON export failed");
    }
  }, [canvas, showNotice]);

  const exportPng = useCallback(() => {
    downloadCanvasPng(canvas)
      .then(() => showNotice("Canvas PNG downloaded"))
      .catch(() => showNotice("PNG export failed"));
  }, [canvas, showNotice]);

  /* ------------------------- keyboard ----------------------------- */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const editing = !!el && (
        el.tagName === "TEXTAREA" ||
        el.tagName === "INPUT" ||
        el.tagName === "SELECT" ||
        el.isContentEditable
      );
      if (editing) return;

      const mod = event.ctrlKey || event.metaKey;
      if (!mod) {
        if (event.key === "Escape") {
          if (drawRef.current) {
            // Cancel an in-progress draw instead of dropping the tool.
            drawRef.current = null;
            setDrawPreview(null);
            setHoveredShape(null);
            return;
          }
          setActiveTool("select");
          setSelectedNodeIds(new Set());
          setEditingLabelId(null);
          return;
        }
        const toolShortcuts: Record<string, ToolId> = {
          v: "select",
          n: "note",
          t: "text",
          r: "rectangle",
          o: "circle",
          d: "diamond",
          g: "triangle",
          l: "line",
          a: "arrow",
          c: "connector",
          s: "curved",
          e: "elbow",
          p: "freeform",
          f: "frame",
          i: "image",
        };
        const tool = toolShortcuts[event.key.toLowerCase()];
        if (tool) {
          setActiveTool(tool);
          return;
        }
        if ((event.key === "Delete" || event.key === "Backspace") && selectedNodeIds.size > 0) {
          event.preventDefault();
          const ids = new Set(selectedNodeIds);
          // Deleting a node detaches connectors referencing it (never deletes them).
          setNodes(prev => applyNodeDeletion(prev, ids));
          setSelectedNodeIds(new Set());
        }
        return;
      }

      const key = event.key.toLowerCase();

      // Undo: Ctrl+Z · Redo: Ctrl+Shift+Z / Ctrl+Y
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (key === "y") {
        event.preventDefault();
        redo();
        return;
      }

      // Group: Ctrl+G · Ungroup: Ctrl+Shift+G
      if (key === "g") {
        event.preventDefault();
        if (event.shiftKey) ungroupSelection();
        else groupSelection();
        return;
      }

      const selected = nodesRef.current.filter(n => selectedNodeIds.has(n.id));

      // Copy: Ctrl+C
      if (key === "c") {
        event.preventDefault();
        setClipboardNodes(selected);
        return;
      }
      // Cut: Ctrl+X
      if (key === "x") {
        if (selected.length === 0) return;
        event.preventDefault();
        setClipboardNodes(selected);
        const ids = new Set(selected.map(n => n.id));
        setNodes(prev => applyNodeDeletion(prev, ids));
        setSelectedNodeIds(new Set());
        return;
      }
      // Paste: Ctrl+V
      if (key === "v") {
        if (clipboardNodes.length === 0) return;
        event.preventDefault();
        const pasted = cloneNodes(clipboardNodes, 40, 40);
        setNodes(prev => [...prev, ...pasted]);
        setSelectedNodeIds(new Set(pasted.map(n => n.id)));
        return;
      }
      // Duplicate: Ctrl+D
      if (key === "d") {
        if (selected.length === 0) return;
        event.preventDefault();
        const duplicated = cloneNodes(selected, 30, 30);
        setNodes(prev => [...prev, ...duplicated]);
        setSelectedNodeIds(new Set(duplicated.map(n => n.id)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedNodeIds, clipboardNodes, setNodes, undo, redo, cloneNodes, groupSelection, ungroupSelection]);

  /* ---------------------------- render ---------------------------- */

  const zoomPercent = Math.round(viewport.zoom * 100);
  const selectedNodes = nodes.filter(n => selectedNodeIds.has(n.id));
  const singleSelected = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const canConnect = selectedNodes.filter(n => !isPathNode(n)).length === 2;
  const hiddenCount = nodes.filter(n => n.visible === false).length;
  // Respect stored layering: lower z_index renders first (behind).
  const orderedNodes = [...nodes].sort((a, b) => a.z_index - b.z_index);
  // Resolve every path's geometry once per render; gesture handlers read this
  // through the ref so they always see the latest frame.
  const nodeById = new Map(orderedNodes.map(n => [n.id, n]));
  const resolvedById = new Map<string, ResolvedPath>();
  for (const n of orderedNodes) {
    if (isPathNode(n)) resolvedById.set(n.id, resolvePath(n, nodeById));
  }
  resolvedByIdRef.current = resolvedById;
  const colorableTypes = new Set<CanvasNodeType>(["note", "text", "rectangle", "circle", "diamond", "triangle", "frame"]);

  // Arrange / grouping affordances (locked and hidden nodes never move).
  const movableSelected = selectedNodes.filter(n => !n.locked && n.visible !== false);
  const groupableSelected = movableSelected.filter(n => !isPathNode(n));
  const canAlign = movableSelected.length >= 2;
  const canDistribute = movableSelected.length >= 3;
  const canGroup = groupableSelected.length >= 2;
  const canUngroup = selectedNodes.some(n => typeof n.data.groupId === "string");

  // Dashed outlines drawn around groups whose members are currently selected.
  const groupBoxes: { id: string; x: number; y: number; width: number; height: number }[] = [];
  {
    const byGroup = new Map<string, CanvasNode[]>();
    for (const n of orderedNodes) {
      if (isPathNode(n) || n.visible === false) continue;
      const gid = typeof n.data.groupId === "string" ? n.data.groupId : null;
      if (!gid) continue;
      const list = byGroup.get(gid);
      if (list) list.push(n);
      else byGroup.set(gid, [n]);
    }
    for (const [gid, members] of byGroup) {
      if (members.length < 2 || !members.some(m => selectedNodeIds.has(m.id))) continue;
      const pad = 8;
      const minX = Math.min(...members.map(m => m.x));
      const minY = Math.min(...members.map(m => m.y));
      const maxX = Math.max(...members.map(m => m.x + m.width));
      const maxY = Math.max(...members.map(m => m.y + m.height));
      groupBoxes.push({
        id: gid,
        x: minX - pad,
        y: minY - pad,
        width: maxX - minX + pad * 2,
        height: maxY - minY + pad * 2,
      });
    }
  }

  // Minimap: fit content + current viewport into a fixed box (world → minimap).
  const MINIMAP_W = 176;
  const MINIMAP_H = 116;
  const minimapNodes = nodes.filter(n => n.visible !== false);
  let mmBox: { x: number; y: number; width: number; height: number } | null = null;
  if (minimapNodes.length > 0) {
    const minX = Math.min(...minimapNodes.map(n => n.x));
    const minY = Math.min(...minimapNodes.map(n => n.y));
    const maxX = Math.max(...minimapNodes.map(n => n.x + n.width));
    const maxY = Math.max(...minimapNodes.map(n => n.y + n.height));
    mmBox = { x: minX, y: minY, width: Math.max(maxX - minX, 1), height: Math.max(maxY - minY, 1) };
  }
  if (surfaceSize.width > 0 && surfaceSize.height > 0) {
    const vpBox = {
      x: -viewport.x / viewport.zoom,
      y: -viewport.y / viewport.zoom,
      width: surfaceSize.width / viewport.zoom,
      height: surfaceSize.height / viewport.zoom,
    };
    if (mmBox) {
      const right = Math.max(mmBox.x + mmBox.width, vpBox.x + vpBox.width);
      const bottom = Math.max(mmBox.y + mmBox.height, vpBox.y + vpBox.height);
      mmBox = {
        x: Math.min(mmBox.x, vpBox.x),
        y: Math.min(mmBox.y, vpBox.y),
        width: Math.max(right - Math.min(mmBox.x, vpBox.x), 1),
        height: Math.max(bottom - Math.min(mmBox.y, vpBox.y), 1),
      };
    } else {
      mmBox = { ...vpBox, width: Math.max(vpBox.width, 1), height: Math.max(vpBox.height, 1) };
    }
  }
  if (!mmBox) mmBox = { x: 0, y: 0, width: 1, height: 1 };
  const mmScale = Math.min((MINIMAP_W - 12) / mmBox.width, (MINIMAP_H - 12) / mmBox.height);
  const mmOffsetX = (MINIMAP_W - mmBox.width * mmScale) / 2 - mmBox.x * mmScale;
  const mmOffsetY = (MINIMAP_H - mmBox.height * mmScale) / 2 - mmBox.y * mmScale;
  const toMinimap = (wx: number, wy: number) => ({ x: wx * mmScale + mmOffsetX, y: wy * mmScale + mmOffsetY });
  const vpTopLeft = toMinimap(-viewport.x / viewport.zoom, -viewport.y / viewport.zoom);
  const vpSize = {
    width: (surfaceSize.width / viewport.zoom) * mmScale,
    height: (surfaceSize.height / viewport.zoom) * mmScale,
  };

  const onMinimapPointerDown = (event: React.MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (surfaceSize.width <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const wx = (event.clientX - rect.left - mmOffsetX) / mmScale;
    const wy = (event.clientY - rect.top - mmOffsetY) / mmScale;
    setViewport(prev => ({
      ...prev,
      x: surfaceSize.width / 2 - wx * prev.zoom,
      y: surfaceSize.height / 2 - wy * prev.zoom,
    }));
  };

  const paletteTools: { type: CanvasNodeType; label: string; shortcut: string; icon: React.ReactNode }[] = [
    { type: "note", label: "Sticky note", shortcut: "N", icon: <StickyNote size={16} /> },
    { type: "text", label: "Text", shortcut: "T", icon: <Type size={16} /> },
    { type: "rectangle", label: "Rectangle", shortcut: "R", icon: <Square size={16} /> },
    { type: "circle", label: "Ellipse", shortcut: "O", icon: <Circle size={16} /> },
    { type: "diamond", label: "Diamond", shortcut: "D", icon: <Diamond size={16} /> },
    { type: "triangle", label: "Triangle", shortcut: "G", icon: <Triangle size={16} /> },
    { type: "line", label: "Line", shortcut: "L", icon: <Minus size={16} /> },
    { type: "frame", label: "Frame", shortcut: "F", icon: <Frame size={16} /> },
    { type: "image", label: "Image", shortcut: "I", icon: <ImageIcon size={16} /> },
  ];

  // Line / arrow / connector drawing tools (they stay armed after drawing).
  const pathTools: { tool: PathDrawTool; label: string; shortcut: string; icon: React.ReactNode }[] = [
    { tool: "arrow", label: "Arrow", shortcut: "A", icon: <ArrowRight size={16} /> },
    { tool: "connector", label: "Connector", shortcut: "C", icon: <Link2 size={16} /> },
    { tool: "curved", label: "Curved connector", shortcut: "S", icon: <Spline size={16} /> },
    { tool: "elbow", label: "Elbow connector", shortcut: "E", icon: <Waypoints size={16} /> },
    { tool: "freeform", label: "Freeform connector", shortcut: "P", icon: <PenLine size={16} /> },
  ];

  const copySelection = () => setClipboardNodes(nodes.filter(n => selectedNodeIds.has(n.id)));
  const pasteClipboard = () => {
    if (clipboardNodes.length === 0) return;
    const pasted = cloneNodes(clipboardNodes, 40, 40);
    setNodes(prev => [...prev, ...pasted]);
    setSelectedNodeIds(new Set(pasted.map(n => n.id)));
  };
  const duplicateSelection = () => {
    const source = nodes.filter(n => selectedNodeIds.has(n.id));
    if (source.length === 0) return;
    const duplicated = cloneNodes(source, 30, 30);
    setNodes(prev => [...prev, ...duplicated]);
    setSelectedNodeIds(new Set(duplicated.map(n => n.id)));
  };
  const deleteSelection = () => {
    if (selectedNodeIds.size === 0) return;
    const ids = new Set(selectedNodeIds);
    setNodes(prev => applyNodeDeletion(prev, ids));
    setSelectedNodeIds(new Set());
  };

  const shapeSvg = (node: CanvasNode) => {
    const fill = noteColorValue(node.color);
    const stroke = "rgba(15, 23, 42, 0.30)";
    const common = {
      fill,
      stroke,
      strokeWidth: 1,
      vectorEffect: "non-scaling-stroke" as const,
    };
    switch (node.type) {
      case "circle":
        return <ellipse cx={50} cy={50} rx={49} ry={49} {...common} />;
      case "diamond":
        return <polygon points="50,1 99,50 50,99 1,50" {...common} />;
      case "triangle":
        return <polygon points="50,2 98,98 2,98" {...common} />;
      default:
        return <rect x={1} y={1} width={98} height={98} rx={3} {...common} />;
    }
  };

  const renderNodeBody = (node: CanvasNode) => {
    switch (node.type) {
      case "image": {
        const src = typeof node.data.src === "string" ? node.data.src : "";
        return src ? (
          <img className="canvas-node-image-el" src={src} alt={node.text || "Canvas image"} draggable={false} />
        ) : (
          <div className="canvas-node-image-empty">
            <ImageIcon size={22} />
            <span>Set an image URL</span>
          </div>
        );
      }
      case "frame":
        return (
          <div className="canvas-node-frame-body">
            <span className="canvas-node-frame-label">{node.text || "Frame"}</span>
          </div>
        );
      case "line":
        return (
          <svg
            className="canvas-node-line-svg"
            viewBox={`0 0 ${Math.max(node.width, 1)} ${Math.max(node.height, 1)}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <line x1={0} y1={node.height / 2} x2={node.width} y2={node.height / 2} />
          </svg>
        );
      case "rectangle":
      case "circle":
      case "diamond":
      case "triangle":
        return (
          <>
            <svg className="canvas-node-shape" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {shapeSvg(node)}
            </svg>
            <textarea
              className="canvas-node-text canvas-node-text-shape"
              value={node.text}
              placeholder={NODE_TYPE_LABELS[node.type]}
              spellCheck={false}
              onChange={e => updateNode(node.id, { text: e.target.value })}
              onPointerDown={e => e.stopPropagation()}
              onDoubleClick={e => e.stopPropagation()}
              onBlur={() => setEditingNodeId(prev => (prev === node.id ? null : prev))}
              onKeyDown={e => { if (e.key === "Escape") e.currentTarget.blur(); }}
              aria-label={`${NODE_TYPE_LABELS[node.type]} text`}
            />
          </>
        );
      case "text":
        return (
          <textarea
            className="canvas-node-text canvas-node-text-plain"
            value={node.text}
            placeholder="Text"
            spellCheck={false}
            onChange={e => updateNode(node.id, { text: e.target.value })}
            onPointerDown={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            aria-label="Text"
          />
        );
      case "note":
      default:
        return (
          <textarea
            className="canvas-node-text"
            value={node.text}
            placeholder="Type a note…"
            spellCheck={false}
            onChange={e => updateNode(node.id, { text: e.target.value })}
            onPointerDown={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            aria-label="Note text"
          />
        );
    }
  };

  /** Attachment anchors revealed on hover/selection while a path tool is armed. */
  const renderAttachDots = (node: CanvasNode) => {
    if (!isPathDrawTool(activeTool) || isPathNode(node) || node.visible === false) return null;
    if (hoveredShapeId !== node.id && !selectedNodeIds.has(node.id)) return null;
    const size = ATTACH_DOT_SIZE / viewport.zoom;
    return (
      <div className="canvas-attach-dots" aria-hidden="true">
        {SIDE_ANCHORS.map(side => {
          const p = anchorToWorld(nodeBox(node), side.anchor, node.rotation);
          return (
            <span
              key={side.name}
              className="canvas-attach-dot"
              style={{
                left: p.x - node.x,
                top: p.y - node.y,
                width: size,
                height: size,
                marginLeft: -size / 2,
                marginTop: -size / 2,
              }}
              title={`Draw a connector from the ${side.name} edge`}
              onPointerDown={event => {
                event.stopPropagation();
                event.preventDefault();
                beginDraw(event, p, { nodeId: node.id, anchor: side.anchor, position: p });
              }}
            />
          );
        })}
      </div>
    );
  };

  /** A line/connector node: geometry, arrowheads, handles and its label. */
  const renderPathNode = (node: CanvasNode, resolved: ResolvedPath) => {
    if (!resolved.ok) return null;
    if ((node.visible === false || resolved.hidden) && !showHidden) return null;

    const selected = selectedNodeIds.has(node.id);
    const editable = selected && selectedNodeIds.size === 1 && !node.locked;
    const { style, arrows, label } = resolved.data;
    const stroke = style.stroke;
    const zoom = viewport.zoom;
    const dash = dashArray(style.lineType, style.strokeWidth, style.dashPattern);
    const hitWidth = style.strokeWidth + 10 / zoom;
    const handleSize = HANDLE_SIZE / zoom;
    const handleHalf = handleSize / 2;
    const segs = resolved.segments;
    const first = segs.length > 0 ? segs[0] : null;
    const lastSeg = segs.length > 0 ? segs[segs.length - 1] : null;
    const startHead = first
      ? arrowhead(arrows.start, resolved.start, first.kind === "line" ? first.to : first.c1, arrows.size)
      : null;
    const endHead = lastSeg
      ? arrowhead(arrows.end, resolved.end, lastSeg.kind === "line" ? lastSeg.from : lastSeg.c2, arrows.size)
      : null;

    // Bezier control handles exist only for curved routing.
    const chain = [resolved.start, ...resolved.waypoints, resolved.end];
    const rotation = resolved.raw.rotation && resolved.raw.center ? resolved.raw.rotation : 0;
    const controlHandles: { key: string; segIndex: number; which: number; point: Point; anchor: Point }[] = [];
    if (resolved.data.routing === "curved") {
      resolved.controlOffsets.forEach((pair, segIndex) => {
        pair.forEach((offset, which) => {
          const anchorPoint = chain[segIndex + which];
          if (!anchorPoint) return;
          const rotated = rotateVector(offset, rotation);
          controlHandles.push({
            key: `${segIndex}-${which}`,
            segIndex,
            which,
            anchor: anchorPoint,
            point: { x: anchorPoint.x + rotated.x, y: anchorPoint.y + rotated.y },
          });
        });
      });
    }

    const labelPosition = label
      ? { x: resolved.labelPoint.x + label.offsetX, y: resolved.labelPoint.y + label.offsetY }
      : null;
    const editingLabel = editingLabelId === node.id;

    return (
      <div
        key={node.id}
        className={`canvas-node canvas-node-path canvas-node-${node.type} ${selected ? "canvas-node-selected" : ""} ${draggingNodeId === node.id ? "canvas-node-dragging" : ""}`}
        style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
        data-node-id={node.id}
      >
        <svg className="canvas-path-svg" aria-hidden="true">
          <g transform={`translate(${-node.x} ${-node.y})`}>
            {selected && (
              <path
                className="canvas-path-halo"
                d={resolved.d}
                fill="none"
                stroke="var(--brand-primary, #6855C5)"
                strokeWidth={style.strokeWidth + 6 / zoom}
                strokeLinecap={style.lineCap}
                strokeLinejoin="round"
                strokeDasharray={dash ? dash.join(" ") : undefined}
              />
            )}
            <path
              className="canvas-path-line"
              d={resolved.d}
              fill="none"
              stroke={stroke}
              strokeWidth={style.strokeWidth}
              strokeOpacity={style.opacity}
              strokeLinecap={style.lineCap}
              strokeLinejoin="round"
              strokeDasharray={dash ? dash.join(" ") : undefined}
            />
            {startHead && (
              <path
                className={`canvas-path-arrow ${startHead.fill ? "canvas-path-arrow-filled" : ""}`}
                d={startHead.d}
                fill={startHead.fill ? stroke : "none"}
                stroke={stroke}
                strokeWidth={style.strokeWidth}
                strokeOpacity={style.opacity}
                strokeLinejoin="round"
              />
            )}
            {endHead && (
              <path
                className={`canvas-path-arrow ${endHead.fill ? "canvas-path-arrow-filled" : ""}`}
                d={endHead.d}
                fill={endHead.fill ? stroke : "none"}
                stroke={stroke}
                strokeWidth={style.strokeWidth}
                strokeOpacity={style.opacity}
                strokeLinejoin="round"
              />
            )}
            {/* Invisible, zoom-aware hit target for selecting and dragging. */}
            <path
              className="canvas-path-hit"
              d={resolved.d}
              fill="none"
              stroke="transparent"
              strokeWidth={hitWidth}
              strokeLinecap="round"
              onPointerDown={event => {
                event.stopPropagation();
                if (isPathDrawTool(activeTool)) {
                  beginDraw(event, clientToWorld(event.clientX, event.clientY));
                  return;
                }
                onNodePointerDown(event, node);
              }}
              onPointerMove={onNodePointerMove}
              onPointerUp={endNodeDrag}
              onPointerCancel={endNodeDrag}
              onDoubleClick={event => event.stopPropagation()}
            />
            {editable && (
              <>
                {controlHandles.map(h => (
                  <g key={h.key}>
                    <line
                      className="canvas-path-control-guide"
                      x1={h.anchor.x}
                      y1={h.anchor.y}
                      x2={h.point.x}
                      y2={h.point.y}
                      strokeWidth={1 / zoom}
                    />
                    <circle
                      className="canvas-path-handle canvas-path-handle-control"
                      cx={h.point.x}
                      cy={h.point.y}
                      r={handleHalf * 0.75}
                      onPointerDown={event => beginPathHandle(event, node, "control", h.segIndex * 2 + h.which, null)}
                    />
                  </g>
                ))}
                {resolved.waypoints.map((p, i) => (
                  <circle
                    key={`wp-${i}`}
                    className="canvas-path-handle canvas-path-handle-waypoint"
                    cx={p.x}
                    cy={p.y}
                    r={handleHalf}
                    onPointerDown={event => beginPathHandle(event, node, "waypoint", i, null)}
                    onDoubleClick={event => removeWaypointAt(event, node.id, i)}
                  />
                ))}
                <circle
                  className="canvas-path-handle canvas-path-handle-end"
                  cx={resolved.start.x}
                  cy={resolved.start.y}
                  r={handleHalf}
                  onPointerDown={event => beginPathHandle(event, node, "endpoint", 0, "source")}
                />
                <circle
                  className="canvas-path-handle canvas-path-handle-end"
                  cx={resolved.end.x}
                  cy={resolved.end.y}
                  r={handleHalf}
                  onPointerDown={event => beginPathHandle(event, node, "endpoint", 1, "target")}
                />
              </>
            )}
          </g>
        </svg>

        {labelPosition && label && (
          <div
            className={`canvas-path-label ${selected ? "canvas-path-label-selected" : ""}`}
            style={{
              left: labelPosition.x - node.x,
              top: labelPosition.y - node.y,
            }}
            onPointerDown={event => {
              event.stopPropagation();
              if (editingLabel) return;
              beginPathHandle(event, node, "label", 0, null);
            }}
            onDoubleClick={event => {
              event.stopPropagation();
              beginLabelEdit(node);
            }}
          >
            {editingLabel ? (
              <input
                className="canvas-path-label-input"
                value={labelDraft}
                autoFocus
                onChange={event => setLabelDraft(event.target.value)}
                onBlur={() => commitLabelEdit(node.id)}
                onKeyDown={event => {
                  if (event.key === "Enter") commitLabelEdit(node.id);
                  if (event.key === "Escape") setEditingLabelId(null);
                  event.stopPropagation();
                }}
                onPointerDown={event => event.stopPropagation()}
                aria-label="Connector label"
              />
            ) : (
              label.text
            )}
          </div>
        )}
      </div>
    );
  };

  /** Live preview of the connector currently being drawn. */
  const renderDrawPreview = () => {
    const draw = drawPreview;
    if (!draw) return null;
    const pathPoints = [draw.startPoint, ...draw.points, draw.current];
    const d = pathPoints.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    const dash = dashArray("dashed", 2);
    return (
      <svg className="canvas-draw-preview" aria-hidden="true">
        <path
          d={d}
          fill="none"
          stroke="var(--brand-primary, #6855C5)"
          strokeWidth={2}
          strokeDasharray={dash ? dash.join(" ") : undefined}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {draw.startAttach && (
          <circle
            cx={draw.startAttach.position.x}
            cy={draw.startAttach.position.y}
            r={HANDLE_SIZE / viewport.zoom / 2}
            fill="#fff"
            stroke="var(--brand-primary, #6855C5)"
            strokeWidth={1.5 / viewport.zoom}
          />
        )}
        {draw.target && (
          <circle
            cx={draw.target.position.x}
            cy={draw.target.position.y}
            r={HANDLE_SIZE / viewport.zoom / 2}
            fill="#fff"
            stroke="var(--brand-primary, #6855C5)"
            strokeWidth={1.5 / viewport.zoom}
          />
        )}
      </svg>
    );
  };

  return (
    <div className="canvas-shell">
      {/* Toolbar */}
      <div className="canvas-toolbar" role="toolbar" aria-label="Canvas tools">
        <div className="canvas-toolbar-group" role="group" aria-label="Drawing tools">
          <button
            type="button"
            className={`canvas-tool canvas-tool-icon ${activeTool === "select" ? "canvas-tool-active" : ""}`}
            onClick={() => setActiveTool("select")}
            title="Select (V)"
            aria-label="Select"
            aria-pressed={activeTool === "select"}
          >
            <MousePointer2 size={16} />
          </button>
          {paletteTools.map(tool => (
            <button
              key={tool.type}
              type="button"
              className={`canvas-tool canvas-tool-icon ${activeTool === tool.type ? "canvas-tool-active" : ""}`}
              onClick={() => setActiveTool(prev => (prev === tool.type ? "select" : tool.type))}
              title={`${tool.label} (${tool.shortcut})`}
              aria-label={tool.label}
              aria-pressed={activeTool === tool.type}
            >
              {tool.icon}
            </button>
          ))}
          <span className="canvas-toolbar-sep" />
          {pathTools.map(tool => (
            <button
              key={tool.tool}
              type="button"
              className={`canvas-tool canvas-tool-icon ${activeTool === tool.tool ? "canvas-tool-active" : ""}`}
              onClick={() => setActiveTool(prev => (prev === tool.tool ? "select" : tool.tool))}
              title={`${tool.label} (${tool.shortcut})`}
              aria-label={tool.label}
              aria-pressed={activeTool === tool.tool}
            >
              {tool.icon}
            </button>
          ))}
        </div>

        <span className="canvas-toolbar-sep" />
        <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => zoomByButton(1 / ZOOM_STEP)} title="Zoom out" aria-label="Zoom out" disabled={viewport.zoom <= MIN_ZOOM + 1e-6}>
          <Minus size={16} />
        </button>
        <span className="canvas-zoom" aria-live="polite">{zoomPercent}%</span>
        <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => zoomByButton(ZOOM_STEP)} title="Zoom in" aria-label="Zoom in" disabled={viewport.zoom >= MAX_ZOOM - 1e-6}>
          <Plus size={16} />
        </button>
        <button type="button" className="canvas-tool canvas-tool-icon" onClick={resetView} title="Reset view" aria-label="Reset view">
          <RotateCcw size={16} />
        </button>

        <span className="canvas-toolbar-sep" />
        <button
          type="button"
          className={`canvas-tool canvas-tool-icon ${snapEnabled ? "canvas-tool-active" : ""}`}
          onClick={() => setSnapEnabled(v => !v)}
          title="Snap to grid and objects (hold Alt while dragging to bypass)"
          aria-label="Toggle snapping"
          aria-pressed={snapEnabled}
        >
          <Magnet size={16} />
        </button>
        <button
          type="button"
          className={`canvas-tool canvas-tool-icon ${showMinimap ? "canvas-tool-active" : ""}`}
          onClick={() => setShowMinimap(v => !v)}
          title="Toggle minimap"
          aria-label="Toggle minimap"
          aria-pressed={showMinimap}
        >
          <MapIcon size={16} />
        </button>

        {hiddenCount > 0 && (
          <>
            <span className="canvas-toolbar-sep" />
            <button
              type="button"
              className={`canvas-tool canvas-tool-icon ${showHidden ? "canvas-tool-active" : ""}`}
              onClick={() => setShowHidden(v => !v)}
              title={showHidden ? "Hide hidden nodes" : `Show ${hiddenCount} hidden node${hiddenCount === 1 ? "" : "s"}`}
              aria-label="Toggle hidden nodes"
              aria-pressed={showHidden}
            >
              {showHidden ? <Eye size={16} /> : <EyeOff size={16} />}
            </button>
          </>
        )}

        {selectedNodeIds.size > 0 && (
          <>
            {canAlign && (
              <>
                <span className="canvas-toolbar-sep" />
                <div className="canvas-toolbar-actions" role="group" aria-label="Align and distribute">
                  <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => alignSelection("left")} title="Align left" aria-label="Align left">
                    <AlignHorizontalJustifyStart size={16} />
                  </button>
                  <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => alignSelection("centerX")} title="Align horizontal centres" aria-label="Align horizontal centres">
                    <AlignHorizontalJustifyCenter size={16} />
                  </button>
                  <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => alignSelection("right")} title="Align right" aria-label="Align right">
                    <AlignHorizontalJustifyEnd size={16} />
                  </button>
                  <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => alignSelection("top")} title="Align top" aria-label="Align top">
                    <AlignVerticalJustifyStart size={16} />
                  </button>
                  <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => alignSelection("centerY")} title="Align vertical centres" aria-label="Align vertical centres">
                    <AlignVerticalJustifyCenter size={16} />
                  </button>
                  <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => alignSelection("bottom")} title="Align bottom" aria-label="Align bottom">
                    <AlignVerticalJustifyEnd size={16} />
                  </button>
                  {canDistribute && (
                    <>
                      <span className="canvas-toolbar-sep" />
                      <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => distributeSelection("horizontal")} title="Distribute horizontally" aria-label="Distribute horizontally">
                        <AlignHorizontalDistributeCenter size={16} />
                      </button>
                      <button type="button" className="canvas-tool canvas-tool-icon" onClick={() => distributeSelection("vertical")} title="Distribute vertically" aria-label="Distribute vertically">
                        <AlignVerticalDistributeCenter size={16} />
                      </button>
                    </>
                  )}
                </div>
              </>
            )}

            <span className="canvas-toolbar-sep" />
            <div className="canvas-toolbar-actions" role="group" aria-label="Selection actions">
              <button
                type="button"
                className="canvas-tool canvas-tool-icon"
                onClick={groupSelection}
                disabled={!canGroup}
                title={canGroup ? "Group selection (Ctrl+G)" : "Select at least two nodes to group"}
                aria-label="Group selection"
              >
                <Group size={16} />
              </button>
              <button
                type="button"
                className="canvas-tool canvas-tool-icon"
                onClick={ungroupSelection}
                disabled={!canUngroup}
                title={canUngroup ? "Ungroup selection (Ctrl+Shift+G)" : "No grouped nodes in the selection"}
                aria-label="Ungroup selection"
              >
                <Ungroup size={16} />
              </button>
              <button
                type="button"
                className="canvas-tool canvas-tool-icon"
                onClick={connectSelectedNodes}
                disabled={!canConnect}
                title={canConnect ? "Connect the two selected nodes" : "Select exactly two nodes to connect"}
                aria-label="Connect selected nodes"
              >
                <Link2 size={16} />
              </button>
              <button
                type="button"
                className="canvas-tool canvas-tool-icon"
                onClick={toggleSelectionLock}
                title={selectedNodes.every(n => n.locked) ? "Unlock selection" : "Lock selection"}
                aria-label="Toggle lock"
              >
                {selectedNodes.every(n => n.locked) ? <Lock size={16} /> : <Unlock size={16} />}
              </button>
              <button
                type="button"
                className="canvas-tool canvas-tool-icon"
                onClick={toggleSelectionVisibility}
                title={selectedNodes.every(n => n.visible === false) ? "Show selection" : "Hide selection"}
                aria-label="Toggle visibility"
              >
                {selectedNodes.every(n => n.visible === false) ? <Eye size={16} /> : <EyeOff size={16} />}
              </button>
              <button type="button" className="canvas-tool canvas-tool-icon" onClick={bringSelectionToFront} title="Bring to front" aria-label="Bring to front">
                <BringToFront size={16} />
              </button>
              <button type="button" className="canvas-tool canvas-tool-icon" onClick={sendSelectionToBack} title="Send to back" aria-label="Send to back">
                <SendToBack size={16} />
              </button>
              <button type="button" className="canvas-tool canvas-tool-icon" onClick={copySelection} title="Copy (Ctrl+C)" aria-label="Copy">
                <Copy size={16} />
              </button>
              <button type="button" className="canvas-tool canvas-tool-icon" onClick={pasteClipboard} disabled={clipboardNodes.length === 0} title="Paste (Ctrl+V)" aria-label="Paste">
                <ClipboardPaste size={16} />
              </button>
              <button type="button" className="canvas-tool canvas-tool-icon" onClick={duplicateSelection} title="Duplicate (Ctrl+D)" aria-label="Duplicate">
                <CopyPlus size={16} />
              </button>
              <button type="button" className="canvas-tool canvas-tool-icon canvas-tool-danger" onClick={deleteSelection} title="Delete selection (Del)" aria-label="Delete selection">
                <Trash2 size={16} />
              </button>
            </div>

            {singleSelected && colorableTypes.has(singleSelected.type) && (
              <>
                <span className="canvas-toolbar-sep" />
                <div className="canvas-color-row" role="group" aria-label="Node color">
                  {NOTE_COLORS.map(({ key }) => (
                    <button
                      key={key}
                      type="button"
                      className={`canvas-color ${singleSelected.color === key ? "canvas-color-active" : ""}`}
                      style={{ background: noteColorValue(key) }}
                      onClick={() => updateNode(singleSelected.id, { color: key })}
                      title={`Color: ${key}`}
                      aria-label={`Color ${key}`}
                    />
                  ))}
                </div>
              </>
            )}

            {singleSelected?.type === "image" && (
              <>
                <span className="canvas-toolbar-sep" />
                <form
                  className="canvas-image-url"
                  onSubmit={e => { e.preventDefault(); applyImageUrl(); }}
                >
                  <input
                    value={imageUrlDraft}
                    onChange={e => setImageUrlDraft(e.target.value)}
                    placeholder="https://…/image.png"
                    aria-label="Image URL"
                  />
                  <button type="submit" className="canvas-tool">Set</button>
                </form>
              </>
            )}
          </>
        )}

        <span className="canvas-toolbar-sep" />
        <div className="canvas-toolbar-actions" role="group" aria-label="Export">
          <button type="button" className="canvas-tool canvas-tool-icon" onClick={exportPng} title="Export the canvas as a PNG image" aria-label="Export PNG">
            <ImageDown size={16} />
          </button>
          <button type="button" className="canvas-tool canvas-tool-icon" onClick={exportJson} title="Export the canvas as JSON" aria-label="Export JSON">
            <FileJson size={16} />
          </button>
        </div>
      </div>

      {/* Infinite surface */}
      <div
        ref={surfaceRef}
        className={`canvas-surface canvas-grid ${panning ? "canvas-panning" : ""} ${draggingNodeId ? "canvas-dragging-node" : ""} ${activeTool !== "select" ? "canvas-tool-armed" : ""}`}
        style={{
          backgroundSize: `${GRID * viewport.zoom}px ${GRID * viewport.zoom}px`,
          backgroundPosition: `${viewport.x}px ${viewport.y}px`,
        }}
        onPointerDown={onSurfacePointerDown}
        onPointerMove={onSurfacePointerMove}
        onPointerUp={endSurfaceGesture}
        onPointerCancel={endSurfaceGesture}
        onDoubleClick={onSurfaceDoubleClick}
        role="application"
        aria-label={`Infinite canvas: ${canvas.name}`}
      >
        <div className="canvas-world" style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`, transformOrigin: "0 0" }}>
          {/* Dashed outlines around the currently-selected groups. */}
          {groupBoxes.map(box => (
            <div
              key={box.id}
              className="canvas-group-box"
              style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
              aria-hidden="true"
            />
          ))}
          {orderedNodes
            .filter(node => node.visible !== false || showHidden)
            .map(node => {
              if (isPathNode(node)) {
                const resolved = resolvedById.get(node.id) ?? resolvePath(node, nodeById);
                return renderPathNode(node, resolved);
              }
              const selected = selectedNodeIds.has(node.id);
              const hidden = node.visible === false;
              return (
                <div
                  key={node.id}
                  className={`canvas-node canvas-node-${node.type} ${selected ? "canvas-node-selected" : ""} ${draggingNodeId === node.id ? "canvas-node-dragging" : ""} ${hidden ? "canvas-node-hidden" : ""} ${node.locked ? "canvas-node-locked" : ""} ${editingNodeId === node.id ? "canvas-node-editing" : ""}`}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                    transform: node.rotation ? `rotate(${node.rotation}deg)` : undefined,
                    background: node.type === "note" ? noteColorValue(node.color) : undefined,
                  }}
                  onPointerDown={e => onNodePointerDown(e, node)}
                  onPointerMove={onNodePointerMove}
                  onPointerUp={endNodeDrag}
                  onPointerCancel={endNodeDrag}
                  onDoubleClick={e => onNodeDoubleClick(e, node)}
                >
                  {renderNodeBody(node)}
                  {renderAttachDots(node)}
                  {node.locked && (
                    <span className="canvas-node-badge" title="Locked"><Lock size={12} /></span>
                  )}
                  {hidden && (
                    <span className="canvas-node-badge canvas-node-badge-hidden" title="Hidden"><EyeOff size={12} /></span>
                  )}
                  {selected && selectedNodeIds.size === 1 && !node.locked &&
                    RESIZE_HANDLES.map(handle => (
                      <div
                        key={handle}
                        className="canvas-resize-handle"
                        data-handle={handle}
                        style={{ ...handleStyle(handle, viewport.zoom), cursor: resizeHandleCursor(handle) }}
                      />
                    ))}
                  {selected && selectedNodeIds.size === 1 && !node.locked && (
                    <div
                      className="canvas-rotate-handle"
                      style={{
                        top: -(ROTATE_HANDLE_OFFSET / viewport.zoom),
                        width: ROTATE_HANDLE_SIZE / viewport.zoom,
                        height: ROTATE_HANDLE_SIZE / viewport.zoom,
                        marginLeft: -(ROTATE_HANDLE_SIZE / viewport.zoom) / 2,
                        fontSize: Math.max(10, 11 / viewport.zoom),
                      }}
                      onPointerDown={e => onRotateHandlePointerDown(e, node)}
                      onPointerMove={onRotateHandlePointerMove}
                      onPointerUp={onRotateHandlePointerUp}
                      onPointerCancel={onRotateHandlePointerUp}
                      title="Drag to rotate · hold Shift for 15° steps"
                      role="button"
                      aria-label="Rotate node"
                    >
                      <RotateCw size="1em" />
                    </div>
                  )}
                </div>
              );
            })}

          {/* Live preview of a connector being drawn (world coordinates). */}
          {renderDrawPreview()}
        </div>

        {/* Marquee lives in surface space (sibling of the transformed world). */}
        {marquee.end !== null && (
          <div
            className="canvas-marquee"
            style={{
              position: "absolute",
              top: Math.min(marquee.start.y, marquee.end.y),
              left: Math.min(marquee.start.x, marquee.end.x),
              width: Math.abs(marquee.end.x - marquee.start.x),
              height: Math.abs(marquee.end.y - marquee.start.y),
            }}
          />
        )}

        {/* Smart guides: world-space alignment lines surfaced while dragging. */}
        {guides.vertical.map((x, i) => (
          <div
            key={`guide-v-${i}`}
            className="canvas-guide canvas-guide-v"
            style={{ left: x * viewport.zoom + viewport.x }}
            aria-hidden="true"
          />
        ))}
        {guides.horizontal.map((y, i) => (
          <div
            key={`guide-h-${i}`}
            className="canvas-guide canvas-guide-h"
            style={{ top: y * viewport.zoom + viewport.y }}
            aria-hidden="true"
          />
        ))}

        {/* Minimap: click to jump the viewport around the content. */}
        {showMinimap && (
          <div
            className="canvas-minimap"
            style={{ width: MINIMAP_W, height: MINIMAP_H }}
            onPointerDown={onMinimapPointerDown}
            title="Minimap · click to move the view"
            role="presentation"
          >
            {minimapNodes.map(n => {
              const p = toMinimap(n.x, n.y);
              return (
                <span
                  key={n.id}
                  className="canvas-minimap-node"
                  style={{
                    left: p.x,
                    top: p.y,
                    width: Math.max(n.width * mmScale, 1),
                    height: Math.max(n.height * mmScale, 1),
                  }}
                />
              );
            })}
            <span
              className="canvas-minimap-viewport"
              style={{
                left: vpTopLeft.x,
                top: vpTopLeft.y,
                width: Math.max(vpSize.width, 2),
                height: Math.max(vpSize.height, 2),
              }}
            />
          </div>
        )}
      </div>

      {/* Contextual properties panel for the selected line/connector. */}
      {singleSelected && isPathNode(singleSelected) && (
        <ConnectorPanel
          data={getConnectorData(singleSelected)}
          onChange={edit => updateConnectorData(singleSelected.id, edit)}
          onClose={() => setSelectedNodeIds(new Set())}
        />
      )}

      {notice && (
        <div className="canvas-notice" role="status">
          {notice}
        </div>
      )}

      <div className="canvas-hint">
        {activeTool === "select"
          ? "Drag background to pan · scroll to zoom · Shift+drag marquee · double-click note · Ctrl+G group · Alt bypasses snapping"
          : isPathDrawTool(activeTool)
            ? `Drag to draw “${TOOL_LABELS[activeTool]}” · hover a shape to attach it · Esc to cancel`
            : `Click the canvas to place “${TOOL_LABELS[activeTool]}” · Esc to cancel`}
      </div>
    </div>
  );
}
