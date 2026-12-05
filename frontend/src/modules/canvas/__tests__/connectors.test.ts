/**
 * Connector model tests: legacy hydration, attachment behaviour across
 * move/resize/rotate, routing conversions, deletion/duplication policy and
 * serialization round-trips.
 */
import { describe, expect, it } from "vitest";
import {
  applyNodeDeletion,
  attachEndpoint,
  attachmentAt,
  bakePathRotation,
  defaultArrows,
  defaultStyle,
  detachEndpoint,
  facingAnchor,
  getConnectorData,
  isConnectableNode,
  isPathNode,
  normalizeConnectorData,
  remapPathReferences,
  resolvePath,
  scalePathData,
  syncPathBBox,
  translatePathData,
  withConnectorData,
  type ConnectorData,
  type ConnectorEndpoint,
} from "../connectors";
import type { CanvasNode } from "../model";
import type { Point } from "../geometry";

/* ------------------------------- fixtures ------------------------------- */

function node(id: string, overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id,
    type: "rectangle",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    z_index: 0,
    locked: false,
    visible: true,
    data: {},
    color: "yellow",
    text: "",
    ...overrides,
  };
}

function connector(
  id: string,
  data: Partial<ConnectorData> = {},
  overrides: Partial<CanvasNode> = {},
): CanvasNode {
  const full: ConnectorData = {
    routing: "straight",
    points: [],
    source: null,
    target: null,
    style: defaultStyle(),
    arrows: defaultArrows(),
    elbowDirection: "h",
    smooth: false,
    ...data,
  };
  return withConnectorData(node(id, { type: "connector", ...overrides }), full);
}

const free = (position: Point): ConnectorEndpoint => ({ nodeId: null, anchor: null, position });
const byId = (nodes: CanvasNode[]): Map<string, CanvasNode> =>
  new Map(nodes.map(n => [n.id, n]));

const near = (p: Point | undefined, x: number, y: number, eps = 0.01): void => {
  expect(p).toBeDefined();
  expect(Math.abs((p as Point).x - x)).toBeLessThanOrEqual(eps);
  expect(Math.abs((p as Point).y - y)).toBeLessThanOrEqual(eps);
};

/* --------------------------------- tests --------------------------------- */

describe("legacy document hydration", () => {
  it("synthesises data for an old { from, to } connector", () => {
    const legacy: CanvasNode = {
      ...node("c1", { type: "connector", x: 10, y: 10, width: 8, height: 8 }),
      data: { from: "a", to: "b" },
    };
    const data = getConnectorData(legacy);
    expect(data.source?.nodeId).toBe("a");
    expect(data.target?.nodeId).toBe("b");
    expect(data.routing).toBe("straight");
    expect(data.arrows.end).toBe("triangle"); // the old SVG marker style
  });

  it("turns an old line node into a horizontal segment", () => {
    const legacy = node("l1", { type: "line", x: 0, y: 0, width: 100, height: 8 });
    const data = getConnectorData(legacy);
    expect(data.source?.position).toEqual({ x: 0, y: 4 });
    expect(data.target?.position).toEqual({ x: 100, y: 4 });
    expect(data.arrows).toEqual({ start: "none", end: "none", size: 10 });
  });

  it("anchors a legacy connector on shape edges like the old renderer", () => {
    const a = node("a", { x: 0, y: 0, width: 100, height: 100 });
    const b = node("b", { x: 300, y: 0, width: 100, height: 100 });
    const legacy: CanvasNode = {
      ...node("c1", { type: "connector", x: 10, y: 10, width: 8, height: 8 }),
      data: { from: "a", to: "b" },
    };
    const resolved = resolvePath(legacy, byId([a, b, legacy]));
    expect(resolved.ok).toBe(true);
    near(resolved.start, 100, 50); // a's right edge
    near(resolved.end, 300, 50); // b's left edge
  });

  it("classifies path vs connectable nodes", () => {
    expect(isPathNode(node("a", { type: "line" }))).toBe(true);
    expect(isPathNode(node("a", { type: "connector" }))).toBe(true);
    expect(isPathNode(node("a"))).toBe(false);
    expect(isConnectableNode(node("a"))).toBe(true);
    expect(isConnectableNode(node("a", { type: "connector" }))).toBe(false);
  });
});

describe("payload validation", () => {
  it("rejects malformed payloads", () => {
    expect(normalizeConnectorData(null)).toBeNull();
    expect(normalizeConnectorData("nope")).toBeNull();
    expect(normalizeConnectorData(42)).toBeNull();
  });

  it("clamps invalid values back to safe defaults", () => {
    const data = normalizeConnectorData({
      routing: "banana",
      points: [{ x: "a" }, 5, { x: 1, y: 2 }],
      style: { strokeWidth: 999, opacity: 5, lineType: "dotted", lineCap: "weird", stroke: "" },
      arrows: { start: "nope", end: "circle", size: 1 },
      label: { text: "hi" },
    });
    expect(data).not.toBeNull();
    expect(data!.routing).toBe("straight");
    expect(data!.points).toEqual([{ x: 1, y: 2 }]);
    expect(data!.style.strokeWidth).toBe(40);
    expect(data!.style.opacity).toBe(1);
    expect(data!.style.lineType).toBe("dotted");
    expect(data!.style.lineCap).toBe("round");
    expect(data!.style.stroke).toBe(defaultStyle().stroke);
    expect(data!.arrows).toEqual({ start: "none", end: "circle", size: 4 });
    expect(data!.label).toEqual({ text: "hi", position: 0.5, offsetX: 0, offsetY: 0 });
  });

  it("survives a JSON round-trip with every property intact", () => {
    const data: ConnectorData = {
      routing: "curved",
      points: [{ x: 10, y: 20 }, { x: 40, y: 90 }],
      controls: [{ x: 5, y: 0 }, { x: -5, y: 0 }],
      source: { nodeId: "a", anchor: { x: 1, y: 0.5 }, position: { x: 100, y: 50 } },
      target: null,
      style: {
        stroke: "#dc2626",
        strokeWidth: 3,
        opacity: 0.5,
        lineType: "dash-dot",
        dashPattern: [1, 2],
        lineCap: "square",
      },
      arrows: { start: "circle", end: "diamond", size: 14 },
      label: { text: "flow", position: 0.25, offsetX: 3, offsetY: -4 },
      elbowDirection: "v",
      smooth: true,
    };
    const restored = normalizeConnectorData(JSON.parse(JSON.stringify(data)));
    expect(restored).toEqual(data);
  });

  it("mirrors endpoint ids into data.from / data.to for old readers", () => {
    const link = connector("p", {
      source: { nodeId: "a", anchor: null, position: { x: 0, y: 0 } },
      target: null,
    });
    expect(link.data.from).toBe("a");
    expect(link.data.to).toBeUndefined();
  });
});

describe("attachment follows attached shapes", () => {
  const a = node("a", { x: 0, y: 0, width: 100, height: 100 });
  const b = node("b", { x: 300, y: 0, width: 100, height: 100 });
  const link = connector("p", {
    source: { nodeId: "a", anchor: { x: 1, y: 0.5 }, position: { x: 100, y: 50 } },
    target: { nodeId: "b", anchor: { x: 0, y: 0.5 }, position: { x: 300, y: 50 } },
  });

  it("glues endpoints to their anchors", () => {
    const r = resolvePath(link, byId([a, b, link]));
    expect(r.ok).toBe(true);
    expect(r.start).toEqual({ x: 100, y: 50 });
    expect(r.end).toEqual({ x: 300, y: 50 });
    expect(r.segments).toHaveLength(1);
  });

  it("follows a moved shape", () => {
    const r = resolvePath(link, byId([{ ...a, y: 120 }, b, link]));
    expect(r.start).toEqual({ x: 100, y: 170 });
    expect(r.end).toEqual({ x: 300, y: 50 });
  });

  it("follows a resized shape via the normalised anchor", () => {
    const r = resolvePath(link, byId([{ ...a, width: 200, height: 50 }, b, link]));
    expect(r.start).toEqual({ x: 200, y: 25 });
  });

  it("follows a rotated shape", () => {
    const r = resolvePath(link, byId([{ ...a, rotation: 90 }, b, link]));
    // Anchor (1, 0.5) = (100, 50); rotating 90° around (50, 50) → (50, 100).
    near(r.start, 50, 100);
  });

  it("never rotates an attached path itself", () => {
    const turned = connector("p", getConnectorData(link), { rotation: 90 });
    const r = resolvePath(turned, byId([a, b, turned]));
    expect(r.start).toEqual({ x: 100, y: 50 });
    expect(r.end).toEqual({ x: 300, y: 50 });
  });

  it("marks a path whose shape is hidden as hidden, but still resolvable", () => {
    const r = resolvePath(link, byId([{ ...a, visible: false }, b, link]));
    expect(r.hidden).toBe(true);
    expect(r.ok).toBe(true);
  });

  it("falls back to the stored position when the attached node is gone", () => {
    const r = resolvePath(link, byId([b, link]));
    expect(r.ok).toBe(true);
    near(r.start, 100, 50);
  });
});

describe("routing", () => {
  it("elbow routing produces only orthogonal segments", () => {
    const link = connector("p", {
      routing: "elbow",
      source: free({ x: 0, y: 0 }),
      target: free({ x: 200, y: 150 }),
    });
    const r = resolvePath(link, byId([link]));
    expect(r.segments.length).toBeGreaterThan(1);
    for (const seg of r.segments) {
      expect(seg.kind).toBe("line");
      if (seg.kind !== "line") continue;
      const orthogonal =
        Math.abs(seg.to.x - seg.from.x) < 1e-6 || Math.abs(seg.to.y - seg.from.y) < 1e-6;
      expect(orthogonal).toBe(true);
    }
  });

  it("curved routing produces cubic segments through the waypoints", () => {
    const link = connector("p", {
      routing: "curved",
      points: [{ x: 50, y: 80 }],
      source: free({ x: 0, y: 0 }),
      target: free({ x: 200, y: 0 }),
    });
    const r = resolvePath(link, byId([link]));
    expect(r.segments).toHaveLength(2); // one cubic per chain interval
    expect(r.segments.every(s => s.kind === "cubic")).toBe(true);
    expect(r.waypoints).toEqual([{ x: 50, y: 80 }]);
  });

  it("freeform smoothing curves the run", () => {
    const link = connector("p", {
      routing: "freeform",
      smooth: true,
      points: [{ x: 100, y: 0 }, { x: 200, y: 50 }],
      source: free({ x: 0, y: 50 }),
      target: free({ x: 300, y: 50 }),
    });
    const r = resolvePath(link, byId([link]));
    expect(r.segments.some(s => s.kind === "cubic")).toBe(true);
  });

  it("straight routing passes through manual waypoints", () => {
    const link = connector("p", {
      routing: "straight",
      points: [{ x: 50, y: 80 }],
      source: free({ x: 0, y: 0 }),
      target: free({ x: 200, y: 0 }),
    });
    const r = resolvePath(link, byId([link]));
    expect(r.samples.some(p => p.x === 50 && p.y === 80)).toBe(true);
    // Default label sits at the arc-length midpoint: seg1 ≈ 94.3, seg2 = 170,
    // so half the run lands 37.8 units along the second leg.
    near(r.labelPoint, 83.4, 62.2, 0.5);
  });

  it("places the label at the requested position along the path", () => {
    const link = connector("p", {
      source: free({ x: 0, y: 0 }),
      target: free({ x: 100, y: 0 }),
      label: { text: "L", position: 0.5, offsetX: 0, offsetY: 0 },
    });
    const r = resolvePath(link, byId([link]));
    near(r.labelPoint, 50, 0);
  });
});

describe("transformations", () => {
  it("translatePathData shifts stored geometry and keeps attachments", () => {
    const link = connector("p", {
      source: free({ x: 10, y: 10 }),
      target: { nodeId: "b", anchor: { x: 0, y: 0.5 }, position: { x: 300, y: 50 } },
      points: [{ x: 50, y: 50 }],
    });
    const data = getConnectorData(translatePathData(link, 15, -5));
    expect(data.source?.position).toEqual({ x: 25, y: 5 });
    expect(data.target?.position).toEqual({ x: 315, y: 45 });
    expect(data.points).toEqual([{ x: 65, y: 45 }]);
    expect(data.target?.nodeId).toBe("b");
  });

  it("scalePathData rescales free ends only", () => {
    const link = connector("p", {
      source: free({ x: 10, y: 10 }),
      target: { nodeId: "b", anchor: { x: 0, y: 0.5 }, position: { x: 300, y: 50 } },
      points: [{ x: 50, y: 50 }],
    });
    const data = getConnectorData(
      scalePathData(link, { x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 200, height: 50 }),
    );
    // sx = 2, sy = 0.5
    expect(data.source?.position).toEqual({ x: 20, y: 5 });
    expect(data.points).toEqual([{ x: 100, y: 25 }]);
    expect(data.target?.nodeId).toBe("b");
    expect(data.target?.position).toEqual({ x: 300, y: 50 });
  });

  it("attachEndpoint snaps to an anchor, clears rotation and stale controls", () => {
    const link = connector("p", {
      routing: "curved",
      controls: [{ x: 5, y: 0 }, { x: -5, y: 0 }],
      source: free({ x: 10, y: 10 }),
      target: null,
    });
    const target = node("a", { rotation: 45 });
    const attached = attachEndpoint({ ...link, rotation: 30 }, "source", target, { x: 1, y: 0.5 });
    const data = getConnectorData(attached);
    expect(data.source?.nodeId).toBe("a");
    expect(data.source?.anchor).toEqual({ x: 1, y: 0.5 });
    // Right-side anchor of a 45°-rotated square: (100, 50) rotated about (50, 50).
    near(data.source?.position, 85.36, 85.36);
    expect(attached.rotation).toBe(0);
    expect(data.controls).toBeUndefined();
  });

  it("detachEndpoint freezes the endpoint in world space", () => {
    const link = connector("p", {
      source: { nodeId: "a", anchor: { x: 1, y: 0.5 }, position: { x: 100, y: 50 } },
      target: null,
    });
    const data = getConnectorData(detachEndpoint(link, "source", { x: 123, y: 45 }));
    expect(data.source).toEqual({ nodeId: null, anchor: null, position: { x: 123, y: 45 } });
  });

  it("bakePathRotation preserves world geometry while dropping rotation", () => {
    const link = connector(
      "p",
      { source: free({ x: 0, y: 0 }), target: free({ x: 100, y: 0 }), points: [{ x: 50, y: 50 }] },
      { rotation: 90 },
    );
    const before = resolvePath(link, byId([link]));
    const baked = bakePathRotation(link, before);
    expect(baked.rotation).toBe(0);
    const after = resolvePath(baked, byId([baked]));
    near(after.start, before.start.x, before.start.y);
    near(after.end, before.end.x, before.end.y);
    near(after.waypoints[0], before.waypoints[0].x, before.waypoints[0].y);
  });

  it("syncPathBBox keeps the node box aligned with the geometry", () => {
    const link = connector(
      "p",
      { source: free({ x: 10, y: 20 }), target: free({ x: 60, y: 20 }) },
      { x: 0, y: 0, width: 8, height: 8 },
    );
    const resolved = resolvePath(link, byId([link]));
    const synced = syncPathBBox(link, resolved);
    expect({
      x: synced.x,
      y: synced.y,
      width: synced.width,
      height: synced.height,
    }).toEqual(resolved.bbox);
    // A second pass changes nothing (same reference → no history entry).
    expect(syncPathBBox(synced, resolved)).toBe(synced);
  });
});

describe("deletion and duplication", () => {
  const a = node("a", { x: 0, y: 0 });
  const b = node("b", { x: 300, y: 0 });
  const link = connector("p", {
    source: { nodeId: "a", anchor: { x: 1, y: 0.5 }, position: { x: 100, y: 50 } },
    target: { nodeId: "b", anchor: { x: 0, y: 0.5 }, position: { x: 300, y: 50 } },
  });

  it("detaches — never deletes — connectors when a shape is removed", () => {
    const after = applyNodeDeletion([a, b, link], new Set(["a"]));
    expect(after.map(n => n.id).sort()).toEqual(["b", "p"]);
    const saved = after.find(n => n.id === "p");
    expect(saved).toBeDefined();
    const data = getConnectorData(saved as CanvasNode);
    expect(data.source).toEqual({ nodeId: null, anchor: null, position: { x: 100, y: 50 } });
    expect(data.target?.nodeId).toBe("b");
    // Still drawable: the frozen end stays where it was.
    const r = resolvePath(saved as CanvasNode, byId(after));
    expect(r.ok).toBe(true);
    near(r.start, 100, 50);
    near(r.end, 300, 50);
  });

  it("removes connectors that are part of the deletion", () => {
    const after = applyNodeDeletion([a, b, link], new Set(["p"]));
    expect(after.map(n => n.id).sort()).toEqual(["a", "b"]);
  });

  it("leaves unrelated connectors untouched (same reference)", () => {
    const after = applyNodeDeletion([a, b, link], new Set(["missing"]));
    expect(after.find(n => n.id === "p")).toBe(link);
  });

  it("remaps references when both ends were duplicated", () => {
    const copy = remapPathReferences({ ...link, id: "p2" }, new Map([["a", "a2"], ["b", "b2"]]));
    const data = getConnectorData(copy);
    expect(data.source?.nodeId).toBe("a2");
    expect(data.target?.nodeId).toBe("b2");
  });

  it("keeps pointing at originals for nodes outside the copied set", () => {
    const data = getConnectorData(remapPathReferences(link, new Map([["a", "a2"]])));
    expect(data.source?.nodeId).toBe("a2");
    expect(data.target?.nodeId).toBe("b");
  });

  it("leaves non-path nodes untouched", () => {
    expect(remapPathReferences(a, new Map([["a", "a2"]]))).toBe(a);
  });
});

describe("attachment rules", () => {
  const a = node("a", { x: 0, y: 0, width: 100, height: 100 });

  it("snaps to the nearest side whenever the pointer is inside a shape", () => {
    const hit = attachmentAt(a, { x: 30, y: 40 }, 0); // threshold is irrelevant inside
    expect(hit).not.toBeNull();
    expect(hit!.anchor).toEqual({ x: 0, y: 0.5 }); // left edge is closest
  });

  it("only snaps outside a shape within the threshold", () => {
    expect(attachmentAt(a, { x: 115, y: 50 }, 28)?.anchor).toEqual({ x: 1, y: 0.5 });
    expect(attachmentAt(a, { x: 200, y: 50 }, 28)).toBeNull();
  });

  it("ignores hidden shapes and paths themselves", () => {
    expect(attachmentAt({ ...a, visible: false }, { x: 30, y: 40 }, 100)).toBeNull();
    expect(attachmentAt(connector("p"), { x: 30, y: 40 }, 100)).toBeNull();
  });

  it("picks the facing anchor when connecting two nodes directly", () => {
    expect(facingAnchor(a, { x: 500, y: 50 })).toEqual({ x: 1, y: 0.5 });
    expect(facingAnchor(a, { x: 50, y: -400 })).toEqual({ x: 0.5, y: 0 });
    expect(facingAnchor(a, { x: -300, y: 50 })).toEqual({ x: 0, y: 0.5 });
  });
});
