/**
 * Pure geometry for the canvas line & connector system.
 *
 * No React, no DOM and no model imports: every function operates on plain
 * points and boxes so the on-screen renderer, the PNG exporter and the tests
 * all share one deterministic implementation.
 */

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };
/** Normalised (0..1) position inside a node box; { x: 0.5, y: 0 } is top-centre. */
export type Anchor = { x: number; y: number };

export type LineType = "solid" | "dashed" | "dotted" | "dash-dot" | "custom";
export type ArrowKind = "none" | "triangle" | "open" | "filled" | "circle" | "diamond";
export type LineCap = "butt" | "round" | "square";
export type ShapeKind = "rect" | "ellipse" | "diamond" | "triangle";

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const clamp01 = (value: number): number => clamp(value, 0, 1);

export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function boxCenter(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Rotate `p` around centre `c` by `degrees` (clockwise, screen coords). */
export function rotateAround(p: Point, c: Point, degrees: number): Point {
  if (!degrees) return p;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Inverse of {@link rotateAround}. */
export function unrotateAround(p: Point, c: Point, degrees: number): Point {
  return rotateAround(p, c, -degrees);
}

/* ------------------------------- anchors ------------------------------- */

/** The four side-centre attachment points plus their outward unit normals. */
export const SIDE_ANCHORS: { name: "top" | "right" | "bottom" | "left"; anchor: Anchor; normal: Point }[] = [
  { name: "top", anchor: { x: 0.5, y: 0 }, normal: { x: 0, y: -1 } },
  { name: "right", anchor: { x: 1, y: 0.5 }, normal: { x: 1, y: 0 } },
  { name: "bottom", anchor: { x: 0.5, y: 1 }, normal: { x: 0, y: 1 } },
  { name: "left", anchor: { x: 0, y: 0.5 }, normal: { x: -1, y: 0 } },
];

/** World position of a normalised anchor inside `box`, honouring rotation. */
export function anchorToWorld(box: Box, anchor: Anchor, rotation = 0): Point {
  const raw: Point = { x: box.x + anchor.x * box.width, y: box.y + anchor.y * box.height };
  return rotation ? rotateAround(raw, boxCenter(box), rotation) : raw;
}

/** Inverse of {@link anchorToWorld}: world point → normalised anchor. */
export function worldToAnchor(box: Box, point: Point, rotation = 0): Anchor {
  const local = rotation ? unrotateAround(point, boxCenter(box), rotation) : point;
  return {
    x: clamp01((local.x - box.x) / Math.max(box.width, 1e-6)),
    y: clamp01((local.y - box.y) / Math.max(box.height, 1e-6)),
  };
}

/** Unit outward normal for an arbitrary normalised anchor (centre → anchor). */
export function anchorNormal(anchor: Anchor): Point {
  let nx = (anchor.x - 0.5) * 2;
  let ny = (anchor.y - 0.5) * 2;
  const len = Math.hypot(nx, ny);
  if (len < 1e-6) return { x: 1, y: 0 };
  nx /= len;
  ny /= len;
  return { x: nx, y: ny };
}

/** Rotate a direction vector (normals are directions, not positions). */
export function rotateVector(v: Point, degrees: number): Point {
  if (!degrees) return v;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos };
}

/* ---------------------------- shape boundaries ---------------------------- */

/** Map a node type to the boundary geometry used for attachment. */
export function shapeKindForNodeType(type: string): ShapeKind {
  switch (type) {
    case "circle":
      return "ellipse";
    case "diamond":
      return "diamond";
    case "triangle":
      return "triangle";
    default:
      return "rect";
  }
}

/** Local-space (unrotated) intersection of a ray from the box centre toward `toward`. */
function boundaryLocal(shape: ShapeKind, box: Box, toward: Point): Point {
  const c = boxCenter(box);
  let dx = toward.x - c.x;
  let dy = toward.y - c.y;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
    dx = 1; // degenerate: point sits on the centre → project along +x
  }
  const hw = Math.max(box.width, 1e-6) / 2;
  const hh = Math.max(box.height, 1e-6) / 2;

  if (shape === "ellipse") {
    const t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
    return { x: c.x + dx * t, y: c.y + dy * t };
  }

  let poly: Point[];
  if (shape === "diamond") {
    poly = [
      { x: c.x, y: c.y - hh },
      { x: c.x + hw, y: c.y },
      { x: c.x, y: c.y + hh },
      { x: c.x - hw, y: c.y },
    ];
  } else if (shape === "triangle") {
    // Matches the triangle nodes rendered by the editor: apex top-centre.
    poly = [
      { x: c.x, y: box.y },
      { x: box.x + box.width, y: box.y + box.height },
      { x: box.x, y: box.y + box.height },
    ];
  } else {
    // Axis-aligned rectangle: simple scale-to-edge ray cast.
    const scaleX = dx !== 0 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
    const scaleY = dy !== 0 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
    const scale = Math.min(scaleX, scaleY);
    return { x: c.x + dx * scale, y: c.y + dy * scale };
  }

  // Polygon ray cast: smallest positive intersection parameter.
  let best = Number.POSITIVE_INFINITY;
  let hit: Point = { x: c.x + dx, y: c.y + dy };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-9) continue;
    const t = ((a.x - c.x) * ey - (a.y - c.y) * ex) / denom;
    const u = ((a.x - c.x) * dy - (a.y - c.y) * dx) / denom;
    if (t > 0 && u >= 0 && u <= 1 && t < best) {
      best = t;
      hit = { x: c.x + dx * t, y: c.y + dy * t };
    }
  }
  return hit;
}

/** World point where the shape boundary faces `toward` (honours rotation). */
export function boundaryPoint(shape: ShapeKind, box: Box, toward: Point, rotation = 0): Point {
  const localToward = rotation ? unrotateAround(toward, boxCenter(box), rotation) : toward;
  const localHit = boundaryLocal(shape, box, localToward);
  return rotation ? rotateAround(localHit, boxCenter(box), rotation) : localHit;
}

/**
 * Is `point` inside the shape (world space, rotation aware)?
 * Used for attachment: clicks inside a shape always snap to its boundary.
 */
export function pointInsideShape(shape: ShapeKind, box: Box, point: Point, rotation = 0): boolean {
  const p = rotation ? unrotateAround(point, boxCenter(box), rotation) : point;
  const c = boxCenter(box);
  const hw = Math.max(box.width, 1e-6) / 2;
  const hh = Math.max(box.height, 1e-6) / 2;
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  switch (shape) {
    case "ellipse":
      return (dx / hw) ** 2 + (dy / hh) ** 2 <= 1;
    case "diamond":
      return Math.abs(dx) / hw + Math.abs(dy) / hh <= 1;
    case "triangle": {
      // Apex top-centre, matching boundaryLocal().
      const a = { x: c.x, y: box.y };
      const b = { x: box.x + box.width, y: box.y + box.height };
      const cc = { x: box.x, y: box.y + box.height };
      const sign = (p1: Point, p2: Point, p3: Point) =>
        (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
      const d1 = sign(p, a, b);
      const d2 = sign(p, b, cc);
      const d3 = sign(p, cc, a);
      const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
      const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
      return !(hasNeg && hasPos);
    }
    default:
      return Math.abs(dx) <= hw && Math.abs(dy) <= hh;
  }
}

export type Attachment = { anchor: Anchor; position: Point; distance: number };

/**
 * Best attachment for a pointer at `point`: the closest of the four side
 * anchors or a projection onto the shape boundary. Works in world space so
 * rotated shapes attach correctly.
 */
export function nearestAttachment(
  shape: ShapeKind,
  box: Box,
  point: Point,
  rotation = 0,
): Attachment {
  let best: Attachment = { anchor: SIDE_ANCHORS[0].anchor, position: { x: 0, y: 0 }, distance: Number.POSITIVE_INFINITY };
  for (const side of SIDE_ANCHORS) {
    const position = anchorToWorld(box, side.anchor, rotation);
    const d = distance(position, point);
    if (d < best.distance) best = { anchor: side.anchor, position, distance: d };
  }
  const projected = worldToAnchor(box, boundaryPoint(shape, box, point, rotation), rotation);
  const projectedPos = anchorToWorld(box, projected, rotation);
  const projectedDist = distance(projectedPos, point);
  if (projectedDist < best.distance) best = { anchor: projected, position: projectedPos, distance: projectedDist };
  return best;
}

/* ------------------------------- segments ------------------------------- */

export type Segment =
  | { kind: "line"; from: Point; to: Point }
  | { kind: "cubic"; from: Point; c1: Point; c2: Point; to: Point };

const round = (v: number): number => Math.round(v * 100) / 100;

export function polylineSegments(points: Point[]): Segment[] {
  const segs: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    if (distance(from, to) < 1e-6) continue;
    segs.push({ kind: "line", from, to });
  }
  return segs;
}

/**
 * Smooth Catmull-Rom style path through the points (converted to cubic
 * segments) — used by the freeform "smooth" option.
 */
export function smoothSegments(points: Point[]): Segment[] {
  if (points.length < 2) return [];
  if (points.length === 2) return polylineSegments(points);
  const segs: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(i - 1, 0)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(i + 2, points.length - 1)];
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    segs.push({ kind: "cubic", from: p1, c1, c2, to: p2 });
  }
  return segs;
}

export function segmentsToD(segments: Segment[]): string {
  if (segments.length === 0) return "";
  let d = `M ${round(segments[0].from.x)} ${round(segments[0].from.y)}`;
  for (const seg of segments) {
    if (seg.kind === "line") {
      d += ` L ${round(seg.to.x)} ${round(seg.to.y)}`;
    } else {
      d += ` C ${round(seg.c1.x)} ${round(seg.c1.y)} ${round(seg.c2.x)} ${round(seg.c2.y)} ${round(seg.to.x)} ${round(seg.to.y)}`;
    }
  }
  return d;
}

export function cubicPoint(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * c1.x + c * c2.x + d * p3.x,
    y: a * p0.y + b * c1.y + c * c2.y + d * p3.y,
  };
}

/** Default control points that leave each endpoint along its normal (or axis). */
export function defaultCurveControls(
  from: Point,
  fromNormal: Point | null,
  to: Point,
  toNormal: Point | null,
): { c1: Point; c2: Point } {
  const d = distance(from, to) || 1;
  const len = clamp(d * 0.5, 16, 160);
  const t1 = fromNormal ?? axisToward(from, to);
  const t2 = toNormal ?? axisToward(to, from);
  return {
    c1: { x: from.x + t1.x * len, y: from.y + t1.y * len },
    c2: { x: to.x + t2.x * len, y: to.y + t2.y * len },
  };
}

/** Unit vector along the dominant axis from `from` toward `to`. */
export function axisToward(from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return { x: dx < 0 ? -1 : 1, y: 0 };
  return { x: 0, y: dy < 0 ? -1 : 1 };
}

/* ------------------------------ arrowheads ------------------------------ */

export type Arrowhead = { d: string; fill: boolean };

/**
 * Build an arrowhead path anchored at `tip` and pointing away from `from`
 * (the previous point along the path), so orientation always follows the
 * rendered geometry rather than a stored angle.
 */
export function arrowhead(kind: ArrowKind, tip: Point, from: Point, size: number): Arrowhead | null {
  if (kind === "none" || size <= 0) return null;
  const s = size;
  let dx = tip.x - from.x;
  let dy = tip.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    dx = 1;
    dy = 0;
  } else {
    dx /= len;
    dy /= len;
  }
  const ux = -dx; // direction pointing backwards along the path
  const uy = -dy;
  const px = -dy; // perpendicular
  const py = dx;
  const f = (n: number): string => String(round(n));

  switch (kind) {
    case "triangle": {
      const b = { x: tip.x + ux * s, y: tip.y + uy * s };
      const c1 = { x: b.x + px * s * 0.55, y: b.y + py * s * 0.55 };
      const c2 = { x: b.x - px * s * 0.55, y: b.y - py * s * 0.55 };
      return {
        d: `M ${f(tip.x)} ${f(tip.y)} L ${f(c1.x)} ${f(c1.y)} L ${f(c2.x)} ${f(c2.y)} Z`,
        fill: false,
      };
    }
    case "filled": {
      const b = { x: tip.x + ux * s, y: tip.y + uy * s };
      const c1 = { x: b.x + px * s * 0.6, y: b.y + py * s * 0.6 };
      const c2 = { x: b.x - px * s * 0.6, y: b.y - py * s * 0.6 };
      return {
        d: `M ${f(tip.x)} ${f(tip.y)} L ${f(c1.x)} ${f(c1.y)} L ${f(c2.x)} ${f(c2.y)} Z`,
        fill: true,
      };
    }
    case "open": {
      const w = s * 0.5;
      const b1 = { x: tip.x + ux * s + px * w, y: tip.y + uy * s + py * w };
      const b2 = { x: tip.x + ux * s - px * w, y: tip.y + uy * s - py * w };
      return {
        d: `M ${f(b1.x)} ${f(b1.y)} L ${f(tip.x)} ${f(tip.y)} L ${f(b2.x)} ${f(b2.y)}`,
        fill: false,
      };
    }
    case "circle": {
      const r = s * 0.5;
      const cx = tip.x + ux * r;
      const cy = tip.y + uy * r;
      return {
        d: `M ${f(cx - r)} ${f(cy)} a ${f(r)} ${f(r)} 0 1 0 ${f(r * 2)} 0 a ${f(r)} ${f(r)} 0 1 0 ${f(-r * 2)} 0 Z`,
        fill: true,
      };
    }
    case "diamond": {
      const total = s * 1.5;
      const mid = { x: tip.x + ux * total * 0.5, y: tip.y + uy * total * 0.5 };
      const back = { x: tip.x + ux * total, y: tip.y + uy * total };
      const w = s * 0.5;
      const m1 = { x: mid.x + px * w, y: mid.y + py * w };
      const m2 = { x: mid.x - px * w, y: mid.y - py * w };
      return {
        d: `M ${f(tip.x)} ${f(tip.y)} L ${f(m1.x)} ${f(m1.y)} L ${f(back.x)} ${f(back.y)} L ${f(m2.x)} ${f(m2.y)} Z`,
        fill: true,
      };
    }
    default:
      return null;
  }
}

/* ------------------------------- dash arrays ------------------------------- */

/** SVG stroke-dasharray for a style; values are world units (scale with zoom). */
export function dashArray(
  lineType: LineType,
  strokeWidth: number,
  custom?: number[],
): number[] | undefined {
  const w = Math.max(strokeWidth, 0.5);
  switch (lineType) {
    case "solid":
      return undefined;
    case "dashed":
      return [4 * w, 3 * w];
    case "dotted":
      return [w, 3 * w];
    case "dash-dot":
      return [4 * w, 3 * w, w, 3 * w];
    case "custom":
      return custom && custom.length >= 2 ? custom.map(v => Math.max(v, 0.5)) : [4 * w, 3 * w];
    default:
      return undefined;
  }
}

/* ------------------------------ elbow routing ------------------------------ */

type Axis = "h" | "v";

function dominanceAxis(from: Point, to: Point, prefer: Axis): Axis {
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  if (dx > dy) return "h";
  if (dy > dx) return "v";
  return prefer;
}

/**
 * Orthogonal route from `start` to `end` through optional `waypoints`.
 *
 * Endpoint normals (present when attached) force the departure/arrival
 * direction so a connector visibly leaves the shape side it is attached to.
 * Free endpoints fall back to the dominant travel axis, breaking ties with
 * `prefer`. The returned list includes both endpoints.
 */
export function elbowWaypoints(
  start: Point,
  startNormal: Point | null,
  waypoints: Point[],
  end: Point,
  endNormal: Point | null,
  prefer: Axis = "h",
): Point[] {
  const STUB = 16;
  const nodes = [start, ...waypoints, end];
  const axisOf = (n: Point | null): Axis | null =>
    n ? (Math.abs(n.x) >= Math.abs(n.y) ? "h" : "v") : null;

  const out: Point[] = [start];
  let prevAxis: Axis | null = null;

  for (let i = 0; i < nodes.length - 1; i++) {
    const A = nodes[i];
    const B = nodes[i + 1];
    const isLast = i === nodes.length - 2;
    let from = A;

    let axisA: Axis;
    if (i === 0) {
      const attached = axisOf(startNormal);
      if (attached && startNormal) {
        axisA = attached;
        const stub = { x: A.x + startNormal.x * STUB, y: A.y + startNormal.y * STUB };
        if (distance(stub, A) > 0.5) {
          out.push(stub);
          from = stub;
        }
      } else {
        axisA = dominanceAxis(A, B, prefer);
      }
    } else {
      axisA = prevAxis ?? dominanceAxis(A, B, prefer);
    }

    let axisB: Axis;
    if (isLast) {
      const attached = axisOf(endNormal);
      axisB = attached ?? dominanceAxis(A, B, prefer);
    } else {
      axisB = dominanceAxis(A, B, prefer);
    }

    const legs: Point[] = [];
    if (axisA === "h" && axisB === "h") {
      const mx = (from.x + B.x) / 2;
      legs.push({ x: mx, y: from.y }, { x: mx, y: B.y }, B);
    } else if (axisA === "v" && axisB === "v") {
      const my = (from.y + B.y) / 2;
      legs.push({ x: from.x, y: my }, { x: B.x, y: my }, B);
    } else if (axisA === "h") {
      legs.push({ x: B.x, y: from.y }, B);
    } else {
      legs.push({ x: from.x, y: B.y }, B);
    }

    for (const p of legs) {
      const last = out[out.length - 1];
      if (distance(last, p) > 0.5) out.push(p);
    }
    const tail = out[out.length - 1];
    const before = out[out.length - 2] ?? from;
    prevAxis = dominanceAxis(before, tail, prefer);
  }

  return out;
}

/* -------------------------------- sampling -------------------------------- */

export type SampledPath = {
  /** Densified polyline for hit-testing, labels and nearest-point queries. */
  points: Point[];
  /** Sample index belonging to each anchor (waypoint chain position). */
  boundaries: number[];
};

function sampleSegment(seg: Segment, out: Point[], per: number): void {
  if (seg.kind === "line") {
    for (let i = 1; i <= per; i++) {
      const t = i / per;
      out.push({ x: seg.from.x + (seg.to.x - seg.from.x) * t, y: seg.from.y + (seg.to.y - seg.from.y) * t });
    }
  } else {
    for (let i = 1; i <= per; i++) {
      out.push(cubicPoint(seg.from, seg.c1, seg.c2, seg.to, i / per));
    }
  }
}

/**
 * Densify `segments` for geometric queries. `anchors` are the logical anchor
 * points (start, waypoints…, end); `boundaries` maps each anchor to the
 * sample index nearest to it so waypoint insertion can address source points
 * regardless of how many rendered segments the routing produced.
 */
export function sampleSegments(segments: Segment[], anchors: Point[]): SampledPath {
  const points: Point[] = [];
  if (segments.length === 0) {
    return { points: anchors.length ? [...anchors] : [{ x: 0, y: 0 }], boundaries: anchors.map((_, i) => i) };
  }
  points.push(segments[0].from);
  for (const seg of segments) sampleSegment(seg, points, 8);
  const boundaries = anchors.map(a => nearestOnPoints(points, a).index);
  return { points, boundaries };
}

/** Point at parameter `t` (0..1 by arc length) along a sampled polyline. */
export function pointAlongPoints(
  points: Point[],
  t: number,
): { point: Point; angle: number } {
  if (points.length === 0) return { point: { x: 0, y: 0 }, angle: 0 };
  if (points.length === 1) return { point: points[0], angle: 0 };
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) total += distance(points[i], points[i + 1]);
  if (total < 1e-6) return { point: points[0], angle: 0 };
  let target = clamp01(t) * total;
  for (let i = 0; i < points.length - 1; i++) {
    const segLen = distance(points[i], points[i + 1]);
    if (target <= segLen || i === points.length - 2) {
      const ratio = segLen < 1e-9 ? 0 : target / segLen;
      return {
        point: {
          x: points[i].x + (points[i + 1].x - points[i].x) * ratio,
          y: points[i].y + (points[i + 1].y - points[i].y) * ratio,
        },
        angle: Math.atan2(points[i + 1].y - points[i].y, points[i + 1].x - points[i].x),
      };
    }
    target -= segLen;
  }
  const last = points[points.length - 1];
  return { point: last, angle: 0 };
}

export type NearestOnPath = { point: Point; index: number; distance: number };

/** Closest point on a sampled polyline and the sample index where it occurs. */
export function nearestOnPoints(points: Point[], query: Point): NearestOnPath {
  let best: NearestOnPath = { point: points[0] ?? { x: 0, y: 0 }, index: 0, distance: Number.POSITIVE_INFINITY };
  for (let i = 0; i < points.length; i++) {
    const d = distance(points[i], query);
    if (d < best.distance) best = { point: points[i], index: i, distance: d };
  }
  return best;
}

/* --------------------------------- boxes --------------------------------- */

/** Bounding box of a point cloud (never smaller than 1×1). */
export function bboxOfPoints(points: Point[]): Box {
  if (points.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, width: Math.max(maxX - minX, 1), height: Math.max(maxY - minY, 1) };
}
