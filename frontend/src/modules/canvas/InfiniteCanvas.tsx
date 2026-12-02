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
  Plus,
  RotateCcw,
  RotateCw,
  SendToBack,
  Square,
  StickyNote,
  Trash2,
  Triangle,
  Type,
  Ungroup,
  Unlock,
} from "lucide-react";
import { downloadCanvasJson, downloadCanvasPng } from "./exporter";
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

type Props = {
  canvas: Canvas;
  /** Functional update of this canvas; parent persists it. */
  onUpdate: (updater: (prev: Canvas) => Canvas) => void;
};

const GRID = 24;
const ZOOM_STEP = 1.15;

type ResizeHandle = "tl" | "tc" | "tr" | "ml" | "mr" | "bl" | "bc" | "br";

const RESIZE_HANDLES: ResizeHandle[] = ["tl", "tc", "tr", "ml", "mr", "bl", "bc", "br"];
const HANDLE_SIZE = 8;
const ROTATE_HANDLE_OFFSET = 30;
const ROTATE_HANDLE_SIZE = 18;
const MIN_NODE_WIDTH = 20;
const MIN_NODE_HEIGHT = 20;
const MAX_NODE_DIMENSION = 2000;
const MAX_HISTORY = 50;
const SNAP_THRESHOLD_PX = 6;

type GuideLines = { vertical: number[]; horizontal: number[] };
const EMPTY_GUIDES: GuideLines = { vertical: [], horizontal: [] };

/** All ids belonging to the same group as `node` (itself if ungrouped). */
function groupMemberIds(nodes: CanvasNode[], node: CanvasNode): string[] {
  const groupId = typeof node.data.groupId === "string" ? node.data.groupId : null;
  if (!groupId) return [node.id];
  const ids = nodes
    .filter(n => n.type !== "connector" && n.data.groupId === groupId)
    .map(n => n.id);
  return ids.length > 0 ? ids : [node.id];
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
    n => n.type !== "connector" && n.visible !== false && !snapshotIds.has(n.id),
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
 * Point where the ray from `from`'s centre toward `to`'s centre leaves
 * `from`'s bounding box. Used to anchor connector arrows on node edges rather
 * than drawing them through the node bodies.
 */
function edgeAnchor(from: CanvasNode, to: CanvasNode): { x: number; y: number } {
  const c = nodeCenter(from);
  const t = nodeCenter(to);
  const dx = t.x - c.x;
  const dy = t.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const halfW = Math.max(from.width, 1) / 2;
  const halfH = Math.max(from.height, 1) / 2;
  const scaleX = dx !== 0 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = dy !== 0 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleX, scaleY);
  return { x: c.x + dx * scale, y: c.y + dy * scale };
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
  const [activeTool, setActiveTool] = useState<CanvasNodeType | "select">("select");
  // Hidden nodes are only shown while this is on, so they stay recoverable.
  const [showHidden, setShowHidden] = useState(false);
  // Draft for the image URL field shown when a single image node is selected.
  const [imageUrlDraft, setImageUrlDraft] = useState("");
  // Node currently in inline text-edit mode (double-click to enter).
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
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

  /* ---------------------------- history --------------------------- */
  // `history` is a stack of committed node snapshots; its last entry is always
  // the state currently displayed. `historyIndex` points at that entry.
  // History lives in refs (not state) so committing never triggers a re-render
  // pattern change and drag/resize frames can bypass it.
  const nodesRef = useRef<CanvasNode[]>(nodes);
  nodesRef.current = nodes;
  const historyRef = useRef<CanvasNode[][]>([]);
  const historyIndexRef = useRef(-1);
  // Node state at the start of the in-progress drag/resize (one commit per gesture).
  const dragStartNodesRef = useRef<CanvasNode[] | null>(null);
  // Coalesce a run of keystrokes in the same note into one history entry.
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
    const current = historyRef.current;
    const idx = historyIndexRef.current;
    // On the first commit seed the stack with the pre-change baseline.
    const base = idx < 0 ? [previous] : current.slice(0, idx + 1);
    let nextHistory = base.concat(next);
    if (nextHistory.length > MAX_HISTORY) {
      nextHistory = nextHistory.slice(nextHistory.length - MAX_HISTORY);
    }
    historyRef.current = nextHistory;
    historyIndexRef.current = nextHistory.length - 1;
  }, []);

  // Undo: step back one committed state.
  const undo = useCallback(() => {
    const idx = historyIndexRef.current;
    if (idx <= 0) return;
    historyIndexRef.current = idx - 1;
    applyNodesRaw(historyRef.current[idx - 1]);
  }, [applyNodesRaw]);

  // Redo: step forward one committed state.
  const redo = useCallback(() => {
    const idx = historyIndexRef.current;
    if (idx < 0 || idx >= historyRef.current.length - 1) return;
    historyIndexRef.current = idx + 1;
    applyNodesRaw(historyRef.current[idx + 1]);
  }, [applyNodesRaw]);

  // Clear selection if all selected nodes disappear.
  useEffect(() => {
    if (selectedNodeIds.size > 0 && !nodes.some(n => selectedNodeIds.has(n.id))) setSelectedNodeIds(new Set());
  }, [nodes, selectedNodeIds]);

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

  const clientToWorld = useCallback((clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const top = rect?.top ?? 0;
    const vp = vpRef.current;
    return screenToWorld(vp, clientX - left, clientY - top);
  }, []);

  /* ----------------------------- zoom ----------------------------- */

  const zoomAt = useCallback(
    (clientX: number, clientY: number, factor: number) => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      const baseX = rect?.left ?? 0;
      const baseY = rect?.top ?? 0;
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
    const rect = surfaceRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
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

    // A shape/text tool is armed: the next background click drops that node.
    if (activeTool !== "select") {
      event.preventDefault();
      const { x, y } = clientToWorld(event.clientX, event.clientY);
      createNodeAt(activeTool, x, y);
      lastToolPlacementRef.current = Date.now();
      setActiveTool("select");
      return;
    }

    setSelectedNodeIds(new Set());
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
    if (marqueeStartRef.current) {
      setMarquee({ start: marqueeStartRef.current, end: surfacePoint(event.clientX, event.clientY) });
      return;
    }
    const pan = panState.current;
    if (!pan) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    setViewport(prev => ({ ...prev, x: pan.origX + dx, y: pan.origY + dy }));
  };

  /** End either a pan or a marquee gesture on pointer-up/cancel. */
  const endSurfaceGesture = (event: React.PointerEvent<HTMLDivElement>) => {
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
          .filter(n => n.type !== "connector" && n.visible !== false)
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
  // Nodes (and their original positions) captured at pointer-down so each
  // pointer-move offsets from the origin instead of accumulating drift.
  const dragSelectionSnapshotRef = useRef<CanvasNode[]>([]);

  const onNodePointerDown = (event: React.PointerEvent<HTMLDivElement>, node: CanvasNode) => {
    if (event.button !== 0) return;
    if (editingNodeId !== node.id) setEditingNodeId(null);
    const target = event.target as HTMLElement;
    if (target.tagName === "TEXTAREA" || target.closest("button")) return;
    event.stopPropagation();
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
    const rect = surfaceRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const top = rect?.top ?? 0;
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

    const startDrag = () => {
      dragStartNodesRef.current = nodesRef.current;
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

  const onNodePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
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
    applyNodesRaw(nodesRef.current.map(n => {
      const o = origin.get(n.id);
      return o ? { ...n, x: o.x + dx, y: o.y + dy } : n;
    }));
  };

  const resizeHandleCursor = (handle: ResizeHandle): string => {
    const cursors: Record<ResizeHandle, string> = {
      tl: "nwse-resize", tc: "ns-resize", tr: "nesw-resize",
      ml: "ew-resize", mr: "ew-resize",
      bl: "nwse-resize", bc: "ns-resize", br: "nesw-resize",
    };
    return cursors[handle] || "default";
  };

  const endNodeDrag = (event: React.PointerEvent<HTMLDivElement>) => {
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
      const now = Date.now();
      if (isTextOnly) {
        const last = lastTextEditRef.current;
        // Coalesce a continuous typing run in the same note into one entry.
        // `stamp` is the history depth at the previous keystroke; if another
        // commit happened in between, this starts a fresh entry.
        const continuing = last !== null
          && last.id === id
          && now - last.at < 1000
          && last.stamp === historyRef.current.length;
        if (continuing) {
          applyNodesRaw(nodesRef.current.map(n => (n.id === id ? { ...n, ...patch } : n)));
        } else {
          setNodes(prev => prev.map(n => (n.id === id ? { ...n, ...patch } : n)));
        }
        lastTextEditRef.current = { id, at: now, stamp: historyRef.current.length };
        return;
      }
      setNodes(prev => prev.map(n => (n.id === id ? { ...n, ...patch } : n)));
    },
    [applyNodesRaw, setNodes],
  );

  /* ---------------------- node actions ---------------------------- */

  /** Clone nodes with fresh ids, remapping connector endpoints when both ends move. */
  const cloneNodes = useCallback((source: CanvasNode[], dx: number, dy: number): CanvasNode[] => {
    const idMap = new Map(source.map(n => [n.id, createId(n.type === "note" ? "note" : n.type)]));
    return source.map(n => {
      const data = { ...n.data };
      if (n.type === "connector") {
        if (typeof data.from === "string") data.from = idMap.get(data.from) ?? data.from;
        if (typeof data.to === "string") data.to = idMap.get(data.to) ?? data.to;
      }
      return { ...n, id: idMap.get(n.id)!, x: n.x + dx, y: n.y + dy, data };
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
        n => selectedNodeIds.has(n.id) && !n.locked && n.type !== "connector" && n.visible !== false,
      ),
    [selectedNodeIds],
  );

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
            case "left": return { ...n, x: minX };
            case "right": return { ...n, x: maxX - n.width };
            case "centerX": return { ...n, x: centerX - n.width / 2 };
            case "top": return { ...n, y: minY };
            case "bottom": return { ...n, y: maxY - n.height };
            case "centerY": return { ...n, y: centerY - n.height / 2 };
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
          return { ...n, ...pos };
        });
        return changed ? next : prev;
      });
    },
    [movableSelection, setNodes],
  );

  /* --------------------------- grouping --------------------------- */

  const groupSelection = useCallback(() => {
    const selection = nodesRef.current.filter(
      n => selectedNodeIds.has(n.id) && n.type !== "connector" && !n.locked,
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
    const selected = nodesRef.current.filter(n => selectedNodeIds.has(n.id) && n.type !== "connector");
    if (selected.length !== 2) return;
    const [from, to] = selected;
    const a = nodeCenter(from);
    const b = nodeCenter(to);
    const connector = createNodeOfType("connector", (a.x + b.x) / 2, (a.y + b.y) / 2, {
      width: 1,
      height: 1,
      z_index: nextZIndex(),
      color: "gray",
      data: { from: from.id, to: to.id },
    });
    setNodes(prev => [...prev, connector]);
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
          setActiveTool("select");
          setSelectedNodeIds(new Set());
          return;
        }
        const toolShortcuts: Record<string, CanvasNodeType | "select"> = {
          v: "select",
          n: "note",
          t: "text",
          r: "rectangle",
          o: "circle",
          d: "diamond",
          l: "line",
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
          setNodes(prev => prev.filter(n => !ids.has(n.id)));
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
        setNodes(prev => prev.filter(n => !ids.has(n.id)));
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
  const canConnect = selectedNodes.filter(n => n.type !== "connector").length === 2;
  const hiddenCount = nodes.filter(n => n.visible === false).length;
  // Respect stored layering: lower z_index renders first (behind).
  const orderedNodes = [...nodes].sort((a, b) => a.z_index - b.z_index);
  const colorableTypes = new Set<CanvasNodeType>(["note", "text", "rectangle", "circle", "diamond", "triangle", "frame"]);

  // Arrange / grouping affordances (connectors and locked nodes never move).
  const movableSelected = selectedNodes.filter(n => n.type !== "connector" && !n.locked);
  const canAlign = movableSelected.length >= 2;
  const canDistribute = movableSelected.length >= 3;
  const canGroup = canAlign;
  const canUngroup = selectedNodes.some(n => typeof n.data.groupId === "string");

  // Dashed outlines drawn around groups whose members are currently selected.
  const groupBoxes: { id: string; x: number; y: number; width: number; height: number }[] = [];
  {
    const byGroup = new Map<string, CanvasNode[]>();
    for (const n of orderedNodes) {
      if (n.type === "connector" || n.visible === false) continue;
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
  const minimapNodes = nodes.filter(n => n.type !== "connector" && n.visible !== false);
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
    setNodes(prev => prev.filter(n => !ids.has(n.id)));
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
            .filter(node => node.type !== "connector")
            .filter(node => node.visible !== false || showHidden)
            .map(node => {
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

          {/* Connector arrows drawn between node edges, above the shapes. */}
          <svg className="canvas-connectors" aria-hidden="true">
            <defs>
              <marker
                id="canvas-connector-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#475569" />
              </marker>
            </defs>
            {nodes
              .filter(n => n.type === "connector")
              .map(connector => {
                if (!showHidden && connector.visible === false) return null;
                const fromId = typeof connector.data.from === "string" ? connector.data.from : null;
                const toId = typeof connector.data.to === "string" ? connector.data.to : null;
                if (!fromId || !toId) return null;
                const from = nodes.find(n => n.id === fromId);
                const to = nodes.find(n => n.id === toId);
                if (!from || !to) return null;
                if (!showHidden && (from.visible === false || to.visible === false)) return null;
                const start = edgeAnchor(from, to);
                const end = edgeAnchor(to, from);
                const selected = selectedNodeIds.has(connector.id);
                return (
                  <g key={connector.id} className={`canvas-connector ${selected ? "canvas-connector-selected" : ""}`}>
                    <line
                      className="canvas-connector-hit"
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      onPointerDown={e => {
                        e.stopPropagation();
                        setSelectedNodeIds(new Set([connector.id]));
                      }}
                    />
                    <line
                      className="canvas-connector-line"
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      markerEnd="url(#canvas-connector-arrow)"
                    />
                  </g>
                );
              })}
          </svg>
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

      {notice && (
        <div className="canvas-notice" role="status">
          {notice}
        </div>
      )}

      <div className="canvas-hint">
        {activeTool === "select"
          ? "Drag background to pan · scroll to zoom · Shift+drag marquee · double-click note · Ctrl+G group · Alt bypasses snapping"
          : `Click the canvas to place a ${NODE_TYPE_LABELS[activeTool].toLowerCase()} · Esc to cancel`}
      </div>
    </div>
  );
}
