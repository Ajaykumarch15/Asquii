/**
 * Connector data model: the bridge between `CanvasNode` records and the pure
 * geometry in `geometry.ts`.
 *
 * Storage conventions
 * - Connector payloads live at `node.data.connector` so existing documents
 *   (plain `{ from, to }` connectors and horizontal `line` nodes) keep
 *   hydrating: {@link getConnectorData} synthesises a payload for them.
 * - Path geometry (endpoints, waypoints, control offsets) is stored in world
 *   coordinates; attached endpoints store a node id plus a normalised anchor
 *   and are re-resolved on every render, so moving/resizing/rotating a shape
 *   updates connectors automatically.
 * - `data.from` / `data.to` are mirrored from the endpoint node ids for
 *   backwards compatibility with older readers.
 */
import {
  SIDE_ANCHORS,
  anchorNormal,
  anchorToWorld,
  bboxOfPoints,
  boundaryPoint,
  clamp01,
  defaultCurveControls,
  distance,
  elbowWaypoints,
  nearestAttachment,
  pointAlongPoints,
  pointInsideShape,
  polylineSegments,
  rotateAround,
  rotateVector,
  sampleSegments,
  segmentsToD,
  shapeKindForNodeType,
  smoothSegments,
  worldToAnchor,
  type Anchor,
  type ArrowKind,
  type Attachment,
  type Box,
  type LineCap,
  type LineType,
  type Point,
  type Segment,
  type ShapeKind,
} from "./geometry";
import type { CanvasNode } from "./model";

export type Routing = "straight" | "curved" | "elbow" | "freeform";

export type ConnectorEndpoint = {
  /** Attached node, or null for a free (absolute) endpoint. */
  nodeId: string | null;
  /** Normalised anchor inside the node box; null until attachment/legacy. */
  anchor: Anchor | null;
  /** World position — authoritative when `nodeId` is null. */
  position: Point;
};

export type ConnectorStyle = {
  stroke: string;
  strokeWidth: number;
  opacity: number;
  lineType: LineType;
  dashPattern?: number[];
  lineCap: LineCap;
};

export type ConnectorArrows = { start: ArrowKind; end: ArrowKind; size: number };

export type ConnectorLabel = {
  text: string;
  /** Position along the path, 0..1 (0.5 = midpoint). */
  position: number;
  offsetX: number;
  offsetY: number;
};

export type ConnectorData = {
  routing: Routing;
  /** Waypoints between the endpoints (world coordinates). */
  points: Point[];
  /** Cubic control *offsets*, two per segment (curved routing only). */
  controls?: Point[];
  source: ConnectorEndpoint | null;
  target: ConnectorEndpoint | null;
  style: ConnectorStyle;
  arrows: ConnectorArrows;
  label?: ConnectorLabel;
  /** Preferred departure axis for elbow auto-routing of free ends. */
  elbowDirection?: "h" | "v";
  /** Freeform smoothing flag. */
  smooth?: boolean;
};

export const DEFAULT_STROKE = "#475569";

export const STROKE_COLORS = [
  "#475569",
  "#0f172a",
  "#dc2626",
  "#ea580c",
  "#16a34a",
  "#2563eb",
  "#7c3aed",
  "#db2777",
];

export function defaultStyle(): ConnectorStyle {
  return { stroke: DEFAULT_STROKE, strokeWidth: 2, opacity: 1, lineType: "solid", lineCap: "round" };
}

export function defaultArrows(end: ArrowKind = "none"): ConnectorArrows {
  return { start: "none", end, size: 10 };
}

export const PATH_NODE_TYPES = new Set(["line", "connector"]);

export function isPathNode(node: CanvasNode): boolean {
  return PATH_NODE_TYPES.has(node.type);
}

/** Nodes connectors may attach to (everything except paths themselves). */
export function isConnectableNode(node: CanvasNode): boolean {
  return !PATH_NODE_TYPES.has(node.type);
}

export function nodeBox(node: CanvasNode): Box {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

const isPoint = (value: unknown): value is Point =>
  !!value && typeof value === "object" && Number.isFinite((value as Point).x) && Number.isFinite((value as Point).y);

const isAnchor = (value: unknown): value is Anchor =>
  isPoint(value) && (value as Anchor).x >= -0.5 && (value as Anchor).x <= 1.5;

function normalizeEndpoint(value: unknown): ConnectorEndpoint | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<ConnectorEndpoint>;
  const nodeId = typeof raw.nodeId === "string" ? raw.nodeId : null;
  const anchor = isAnchor(raw.anchor) ? { x: clamp01(raw.anchor.x), y: clamp01(raw.anchor.y) } : null;
  const position = isPoint(raw.position) ? raw.position : { x: 0, y: 0 };
  if (!nodeId && !isPoint(raw.position)) return null;
  return { nodeId, anchor, position };
}

function normalizeStyle(value: unknown): ConnectorStyle {
  const base = defaultStyle();
  if (!value || typeof value !== "object") return base;
  const raw = value as Partial<ConnectorStyle>;
  const lineTypes: LineType[] = ["solid", "dashed", "dotted", "dash-dot", "custom"];
  const caps: LineCap[] = ["butt", "round", "square"];
  return {
    stroke: typeof raw.stroke === "string" && raw.stroke ? raw.stroke : base.stroke,
    strokeWidth: Number.isFinite(raw.strokeWidth) ? Math.min(Math.max(raw.strokeWidth as number, 0.5), 40) : base.strokeWidth,
    opacity: Number.isFinite(raw.opacity) ? clamp01(raw.opacity as number) : base.opacity,
    lineType: lineTypes.includes(raw.lineType as LineType) ? (raw.lineType as LineType) : base.lineType,
    dashPattern:
      Array.isArray(raw.dashPattern) && raw.dashPattern.length >= 2
        ? raw.dashPattern.filter(v => Number.isFinite(v)).map(v => Math.max(v, 0.5))
        : undefined,
    lineCap: caps.includes(raw.lineCap as LineCap) ? (raw.lineCap as LineCap) : base.lineCap,
  };
}

const ARROW_KINDS: ArrowKind[] = ["none", "triangle", "open", "filled", "circle", "diamond"];

function normalizeArrows(value: unknown): ConnectorArrows {
  const base = defaultArrows();
  if (!value || typeof value !== "object") return base;
  const raw = value as Partial<ConnectorArrows>;
  return {
    start: ARROW_KINDS.includes(raw.start as ArrowKind) ? (raw.start as ArrowKind) : base.start,
    end: ARROW_KINDS.includes(raw.end as ArrowKind) ? (raw.end as ArrowKind) : base.end,
    size: Number.isFinite(raw.size) ? Math.min(Math.max(raw.size as number, 4), 40) : base.size,
  };
}

/** Full validation/defaults pass for a stored payload (JSON import safe). */
export function normalizeConnectorData(raw: unknown): ConnectorData | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<ConnectorData>;
  const routings: Routing[] = ["straight", "curved", "elbow", "freeform"];
  const points = Array.isArray(value.points) ? value.points.filter(isPoint) : [];
  const controls =
    Array.isArray(value.controls) && value.controls.length >= 2
      ? value.controls.filter(isPoint)
      : undefined;
  const label =
    value.label && typeof value.label === "object" && typeof (value.label as ConnectorLabel).text === "string"
      ? {
          text: (value.label as ConnectorLabel).text,
          position: Number.isFinite((value.label as ConnectorLabel).position)
            ? clamp01((value.label as ConnectorLabel).position)
            : 0.5,
          offsetX: Number.isFinite((value.label as ConnectorLabel).offsetX) ? (value.label as ConnectorLabel).offsetX : 0,
          offsetY: Number.isFinite((value.label as ConnectorLabel).offsetY) ? (value.label as ConnectorLabel).offsetY : 0,
        }
      : undefined;
  return {
    routing: routings.includes(value.routing as Routing) ? (value.routing as Routing) : "straight",
    points,
    controls,
    source: normalizeEndpoint(value.source),
    target: normalizeEndpoint(value.target),
    style: normalizeStyle(value.style),
    arrows: normalizeArrows(value.arrows),
    label,
    elbowDirection: value.elbowDirection === "v" ? "v" : value.elbowDirection === "h" ? "h" : "h",
    smooth: value.smooth === true,
  };
}

/**
 * Read the connector payload for a path node, synthesising one for legacy
 * documents:
 * - old `connector` nodes store `{ from, to }` node ids,
 * - old `line` nodes are horizontal segments across their box.
 */
export function getConnectorData(node: CanvasNode): ConnectorData {
  const stored = normalizeConnectorData(node.data.connector);
  if (stored) {
    // Older payloads may only carry from/to inside the stored object.
    if (!stored.source && typeof node.data.from === "string") {
      stored.source = { nodeId: node.data.from, anchor: null, position: { x: node.x, y: node.y } };
    }
    if (!stored.target && typeof node.data.to === "string") {
      stored.target = { nodeId: node.data.to, anchor: null, position: { x: node.x + node.width, y: node.y + node.height } };
    }
    return stored;
  }

  if (node.type === "connector") {
    const fromId = typeof node.data.from === "string" ? node.data.from : null;
    const toId = typeof node.data.to === "string" ? node.data.to : null;
    const mid = { x: node.x, y: node.y };
    return {
      routing: "straight",
      points: [],
      source: fromId ? { nodeId: fromId, anchor: null, position: mid } : null,
      target: toId ? { nodeId: toId, anchor: null, position: { x: mid.x + node.width, y: mid.y + node.height } } : null,
      style: defaultStyle(),
      // Legacy connectors rendered a small end arrow via an SVG marker.
      arrows: defaultArrows("triangle"),
      elbowDirection: "h",
      smooth: false,
    };
  }

  // Legacy line node: horizontal segment through the middle of its box.
  const from = { x: node.x, y: node.y + node.height / 2 };
  const to = { x: node.x + node.width, y: node.y + node.height / 2 };
  return {
    routing: "straight",
    points: [],
    source: { nodeId: null, anchor: null, position: from },
    target: { nodeId: null, anchor: null, position: to },
    style: defaultStyle(),
    arrows: defaultArrows("none"),
    elbowDirection: "h",
    smooth: false,
  };
}

/** Write a payload back onto a node, mirroring `from`/`to` for old readers. */
export function withConnectorData(node: CanvasNode, data: ConnectorData): CanvasNode {
  const dataMap: Record<string, unknown> = { ...node.data, connector: data };
  if (data.source?.nodeId) dataMap.from = data.source.nodeId;
  else delete dataMap.from;
  if (data.target?.nodeId) dataMap.to = data.target.nodeId;
  else delete dataMap.to;
  return { ...node, data: dataMap };
}

/* ------------------------------ resolution ------------------------------ */

export type ResolvedPath = {
  /** False when an endpoint has no usable geometry (nothing to draw). */
  ok: boolean;
  /** An attached endpoint's node is hidden (hide unless showHidden). */
  hidden: boolean;
  start: Point;
  end: Point;
  /** Intermediate anchors in world (post-rotation) coordinates — handle positions. */
  waypoints: Point[];
  segments: Segment[];
  d: string;
  /** Densified polyline (world) for hit tests and labels. */
  samples: Point[];
  /** Sample index per logical anchor (start, waypoints…, end). */
  boundaries: number[];
  bbox: Box;
  labelPoint: Point;
  /** Final control offsets per segment (defaults resolved) — editable state. */
  controlOffsets: Point[][];
  /**
   * Stored (pre-rotation) geometry. `center` is the rotation pivot used at
   * render time; `unrotate()` converts a pointer back into stored space so
   * endpoint/waypoint edits stay exact under rotation.
   */
  raw: { start: Point; end: Point; waypoints: Point[]; rotation: number; center: Point | null };
  data: ConnectorData;
};

type EndpointResolution = {
  point: Point;
  normal: Point | null;
  attachedNodeId: string | null;
  hidden: boolean;
  ok: boolean;
};

function resolveEndpoint(
  ep: ConnectorEndpoint | null,
  otherToward: Point | null,
  byId: Map<string, CanvasNode>,
  shape: ShapeKind,
): EndpointResolution {
  if (!ep) return { point: { x: 0, y: 0 }, normal: null, attachedNodeId: null, hidden: false, ok: false };
  if (ep.nodeId) {
    const node = byId.get(ep.nodeId);
    if (!node) {
      // Orphaned reference: fall back to the last known world position.
      return { point: ep.position, normal: null, attachedNodeId: null, hidden: false, ok: true };
    }
    const box = nodeBox(node);
    let anchor: Anchor;
    if (ep.anchor) {
      anchor = { x: clamp01(ep.anchor.x), y: clamp01(ep.anchor.y) };
    } else {
      // Legacy attachment: intersect the boundary toward the other end,
      // matching the old edgeAnchor() behaviour.
      const toward = otherToward ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const local = boundaryPoint(shape, box, toward, node.rotation);
      anchor = worldToAnchor(box, local, node.rotation);
    }
    const point = anchorToWorld(box, anchor, node.rotation);
    const normal = rotateVector(anchorNormal(anchor), node.rotation);
    return { point, normal, attachedNodeId: node.id, hidden: node.visible === false, ok: true };
  }
  return { point: ep.position, normal: null, attachedNodeId: null, hidden: false, ok: true };
}

/**
 * Resolve a path node's full geometry against the current node set. Pure and
 * deterministic: the same (node, nodes) pair always produces the same path.
 */
export function resolvePath(node: CanvasNode, byId: Map<string, CanvasNode>): ResolvedPath {
  const data = getConnectorData(node);
  const rot = node.rotation || 0;
  const attachedShape = (n: CanvasNode | undefined) =>
    n ? shapeKindForNodeType(n.type) : "rect";

  // Direction hints for legacy anchors (attached ends with anchor === null):
  // cast from the attached node's boundary toward the *other* endpoint.
  const sourceNode = data.source?.nodeId ? byId.get(data.source.nodeId) : undefined;
  const targetNode = data.target?.nodeId ? byId.get(data.target.nodeId) : undefined;
  const sourceToward = targetNode
    ? { x: targetNode.x + targetNode.width / 2, y: targetNode.y + targetNode.height / 2 }
    : data.target?.position ?? null;
  const targetToward = sourceNode
    ? { x: sourceNode.x + sourceNode.width / 2, y: sourceNode.y + sourceNode.height / 2 }
    : data.source?.position ?? null;

  const src = resolveEndpoint(data.source, sourceToward, byId, attachedShape(sourceNode));
  const tgt = resolveEndpoint(data.target, targetToward, byId, attachedShape(targetNode));

  // Rotation is only applied to fully free paths (an invariant maintained by
  // attachEndpoint — attached ends must stay glued to their anchors).
  const applyRotation = rot !== 0 && !src.attachedNodeId && !tgt.attachedNodeId;
  const rawStart = src.point;
  const rawEnd = tgt.point;
  const rawWaypoints = data.points;
  const rotationCenter = applyRotation ? boxCenterOf([rawStart, ...rawWaypoints, rawEnd]) : null;
  const mapPoint = (p: Point): Point => (rotationCenter ? rotateAroundSafe(p, rotationCenter, rot) : p);
  const mapOffset = (o: Point): Point => (rotationCenter ? rotateVector(o, rot) : o);

  const start = mapPoint(rawStart);
  const end = mapPoint(rawEnd);
  const waypoints = rawWaypoints.map(mapPoint);

  let segments: Segment[];
  const controlOffsets: Point[][] = [];
  if (data.routing === "elbow") {
    segments = polylineSegments(elbowWaypoints(start, src.normal, waypoints, end, tgt.normal, data.elbowDirection ?? "h"));
  } else if (data.routing === "curved") {
    const chain = [start, ...waypoints, end];
    const rawChain = [rawStart, ...rawWaypoints, rawEnd];
    const controls: { c1: Point; c2: Point }[] = [];
    for (let i = 0; i < chain.length - 1; i++) {
      const from = chain[i];
      const to = chain[i + 1];
      const nA = i === 0 ? src.normal : null;
      const nB = i === chain.length - 2 ? tgt.normal : null;
      const off1 = data.controls?.[i * 2];
      const off2 = data.controls?.[i * 2 + 1];
      const hasCustom = Boolean(off1 && off2);
      const defaults = defaultCurveControls(from, nA, to, nB);
      const c1 = hasCustom ? { x: from.x + mapOffset(off1 as Point).x, y: from.y + mapOffset(off1 as Point).y } : defaults.c1;
      const c2 = hasCustom ? { x: to.x + mapOffset(off2 as Point).x, y: to.y + mapOffset(off2 as Point).y } : defaults.c2;
      controls.push({ c1, c2 });
      // Offsets are stored unrotated, relative to the stored chain points.
      const rawDefaults = defaultCurveControls(rawChain[i], null, rawChain[i + 1], null);
      controlOffsets.push([
        hasCustom ? (off1 as Point) : { x: rawDefaults.c1.x - rawChain[i].x, y: rawDefaults.c1.y - rawChain[i].y },
        hasCustom ? (off2 as Point) : { x: rawDefaults.c2.x - rawChain[i + 1].x, y: rawDefaults.c2.y - rawChain[i + 1].y },
      ]);
    }
    const segs: Segment[] = [];
    for (let i = 0; i < chain.length - 1; i++) {
      segs.push({ kind: "cubic", from: chain[i], c1: controls[i].c1, c2: controls[i].c2, to: chain[i + 1] });
    }
    segments = segs;
  } else if (data.routing === "freeform" && data.smooth) {
    segments = smoothSegments([start, ...waypoints, end]);
  } else {
    segments = polylineSegments([start, ...waypoints, end]);
  }

  const anchors = [start, ...waypoints, end];
  const sampled = sampleSegments(segments, anchors);
  const samples = sampled.points.length > 0 ? sampled.points : anchors;
  const labelPoint = pointAlongPoints(samples, data.label?.position ?? 0.5).point;

  return {
    ok: src.ok && tgt.ok,
    hidden: src.hidden || tgt.hidden,
    start,
    end,
    waypoints,
    segments,
    d: segmentsToD(segments),
    samples,
    boundaries: sampled.boundaries,
    bbox: bboxOfPoints(samples),
    labelPoint,
    controlOffsets,
    raw: {
      start: rawStart,
      end: rawEnd,
      waypoints: rawWaypoints,
      rotation: rot,
      center: rotationCenter,
    },
    data,
  };
}

/* --------------------------- model transformations --------------------------- */

/**
 * Bake a path's rotation into its stored geometry so subsequent handle edits
 * can work in plain world coordinates (used when an endpoint/waypoint drag
 * starts on a rotated path). Returns the node unchanged when there is no
 * rotation to bake.
 */
export function bakePathRotation(node: CanvasNode, resolved: ResolvedPath): CanvasNode {
  const rot = resolved.raw.rotation;
  const center = resolved.raw.center;
  if (!rot || !center) return node;
  const data = getConnectorData(node);
  const rp = (p: Point): Point => rotateAround(p, center, rot);
  const next: ConnectorData = {
    ...data,
    points: data.points.map(rp),
    controls: data.controls?.map(o => rotateVector(o, rot)),
    source: data.source
      ? { ...data.source, position: data.source.nodeId ? data.source.position : rp(data.source.position) }
      : null,
    target: data.target
      ? { ...data.target, position: data.target.nodeId ? data.target.position : rp(data.target.position) }
      : null,
  };
  return withConnectorData({ ...node, rotation: 0 }, next);
}

/** Move a path node's stored geometry (used while dragging the whole node). */
export function translatePathData(node: CanvasNode, dx: number, dy: number): CanvasNode {
  const data = getConnectorData(node);
  const shift = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  const next: ConnectorData = {
    ...data,
    points: data.points.map(shift),
    source: data.source ? { ...data.source, position: shift(data.source.position) } : null,
    target: data.target ? { ...data.target, position: shift(data.target.position) } : null,
  };
  return withConnectorData(node, next);
}

/** Scale stored geometry when a line node is resized from a box handle. */
export function scalePathData(node: CanvasNode, oldBox: Box, newBox: Box): CanvasNode {
  const data = getConnectorData(node);
  const sx = oldBox.width > 1e-6 ? newBox.width / oldBox.width : 1;
  const sy = oldBox.height > 1e-6 ? newBox.height / oldBox.height : 1;
  const map = (p: Point): Point => ({
    x: newBox.x + (p.x - oldBox.x) * sx,
    y: newBox.y + (p.y - oldBox.y) * sy,
  });
  const mapOffset = (p: Point): Point => ({ x: p.x * sx, y: p.y * sy });
  const next: ConnectorData = {
    ...data,
    points: data.points.map(map),
    controls: data.controls?.map(mapOffset),
    source: data.source && !data.source.nodeId ? { ...data.source, position: map(data.source.position) } : data.source,
    target: data.target && !data.target.nodeId ? { ...data.target, position: map(data.target.position) } : data.target,
  };
  return withConnectorData(node, next);
}

/** Re-sync the node box (x/y/w/h) with the resolved path bounds. */
export function syncPathBBox(node: CanvasNode, resolved: ResolvedPath): CanvasNode {
  const b = resolved.bbox;
  if (
    Math.abs(node.x - b.x) < 0.01 &&
    Math.abs(node.y - b.y) < 0.01 &&
    Math.abs(node.width - b.width) < 0.01 &&
    Math.abs(node.height - b.height) < 0.01
  ) {
    return node;
  }
  return { ...node, x: b.x, y: b.y, width: b.width, height: b.height };
}

/** Attach one endpoint of a path node to a target node at `anchor`. */
export function attachEndpoint(
  node: CanvasNode,
  side: "source" | "target",
  target: CanvasNode,
  anchor: Anchor,
): CanvasNode {
  const data = getConnectorData(node);
  const position = anchorToWorld(nodeBox(target), anchor, target.rotation);
  const endpoint: ConnectorEndpoint = {
    nodeId: target.id,
    anchor: { x: clamp01(anchor.x), y: clamp01(anchor.y) },
    position,
  };
  const next: ConnectorData = { ...data, [side]: endpoint };
  // Fresh defaults for curve controls so the shape re-flows to the new sides.
  if (next.routing === "curved") delete next.controls;
  // Rotation would drag attached ends off their anchors — drop it.
  return withConnectorData({ ...node, rotation: 0 }, next);
}

/** Detach one endpoint, freezing it at `position` (world coordinates). */
export function detachEndpoint(node: CanvasNode, side: "source" | "target", position: Point): CanvasNode {
  const data = getConnectorData(node);
  const next: ConnectorData = { ...data, [side]: { nodeId: null, anchor: null, position } };
  return withConnectorData(node, next);
}

/**
 * Deletion policy: remove `deletedIds`, then detach (never delete) connectors
 * that referenced them, freezing each orphaned end at its last resolved spot.
 * Applied to every node-deletion path so the rule stays consistent.
 */
export function applyNodeDeletion(nodes: CanvasNode[], deletedIds: Set<string>): CanvasNode[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const survivors = nodes.filter(n => !deletedIds.has(n.id));
  const detached: CanvasNode[] = [];
  for (const node of survivors) {
    if (!isPathNode(node)) continue;
    const data = getConnectorData(node);
    const srcGone = data.source?.nodeId && deletedIds.has(data.source.nodeId);
    const tgtGone = data.target?.nodeId && deletedIds.has(data.target.nodeId);
    if (!srcGone && !tgtGone) continue;
    const resolved = resolvePath(node, byId);
    let next = node;
    if (srcGone) next = detachEndpoint(next, "source", resolved.start);
    if (tgtGone) next = detachEndpoint(next, "target", resolved.end);
    detached.push(next);
  }
  if (detached.length === 0) return survivors;
  const byNewId = new Map(detached.map(n => [n.id, n]));
  return survivors.map(n => byNewId.get(n.id) ?? n);
}

/**
 * Remap endpoint references after copy/paste or duplicate. Connections between
 * two duplicated nodes follow the clones; connections to nodes outside the
 * copied set keep pointing at the originals.
 */
export function remapPathReferences(node: CanvasNode, idMap: Map<string, string>): CanvasNode {
  if (!isPathNode(node)) return node;
  const data = getConnectorData(node);
  const remapEp = (ep: ConnectorEndpoint | null): ConnectorEndpoint | null => {
    if (!ep?.nodeId) return ep;
    return { ...ep, nodeId: idMap.get(ep.nodeId) ?? ep.nodeId };
  };
  const next: ConnectorData = { ...data, source: remapEp(data.source), target: remapEp(data.target) };
  return withConnectorData(node, next);
}

/** Pick a facing anchor when connecting two nodes directly (toolbar button). */
export function facingAnchor(from: CanvasNode, toward: Point): Anchor {
  const box = nodeBox(from);
  const local = boundaryPoint(shapeKindForNodeType(from.type), box, toward, from.rotation);
  return worldToAnchor(box, local, from.rotation);
}

/**
 * Closest attachment for a world-space pointer.
 * Inside a shape: always the nearest side anchor (no distance limit).
 * Outside: the nearest anchor within `threshold` world units, else null.
 */
export function attachmentAt(
  node: CanvasNode,
  point: Point,
  threshold: number,
): { anchor: Anchor; distance: number } | null {
  if (!isConnectableNode(node) || node.visible === false) return null;
  const shape = shapeKindForNodeType(node.type);
  const box = nodeBox(node);
  if (pointInsideShape(shape, box, point, node.rotation)) {
    let best: Attachment | null = null;
    for (const side of SIDE_ANCHORS) {
      const position = anchorToWorld(box, side.anchor, node.rotation);
      const d = distance(position, point);
      if (!best || d < best.distance) best = { anchor: side.anchor, position, distance: d };
    }
    return best ? { anchor: best.anchor, distance: best.distance } : null;
  }
  const found = nearestAttachment(shape, box, point, node.rotation);
  return found.distance <= threshold ? { anchor: found.anchor, distance: found.distance } : null;
}

/* Local helpers kept unexported to keep the public surface small. */
function boxCenterOf(points: Point[]): Point {
  const b = bboxOfPoints(points);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

function rotateAroundSafe(p: Point, c: Point, degrees: number): Point {
  if (!degrees) return p;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}
