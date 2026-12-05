/**
 * Pure geometry tests: anchors, boundaries, segments, arrowheads, dashes,
 * elbow routing and sampling. No React, no DOM — these are the invariants the
 * on-screen renderer and the PNG exporter both rely on.
 */
import { describe, expect, it } from "vitest";
import {
  anchorToWorld,
  arrowhead,
  bboxOfPoints,
  boundaryPoint,
  cubicPoint,
  dashArray,
  distance,
  elbowWaypoints,
  nearestOnPoints,
  pointAlongPoints,
  pointInsideShape,
  polylineSegments,
  rotateAround,
  sampleSegments,
  segmentsToD,
  smoothSegments,
  unrotateAround,
  worldToAnchor,
  type Box,
  type Point,
} from "../geometry";

const near = (p: Point, x: number, y: number, eps = 0.01): void => {
  expect(Math.abs(p.x - x)).toBeLessThanOrEqual(eps);
  expect(Math.abs(p.y - y)).toBeLessThanOrEqual(eps);
};

const SQUARE: Box = { x: 0, y: 0, width: 100, height: 100 };

describe("rotation", () => {
  it("rotates a point 90° clockwise around a centre", () => {
    near(rotateAround({ x: 10, y: 0 }, { x: 0, y: 0 }, 90), 0, 10);
  });

  it("unrotateAround inverts rotateAround", () => {
    const p = { x: 37, y: -12 };
    const c = { x: 5, y: 9 };
    near(unrotateAround(rotateAround(p, c, 37), c, 37), p.x, p.y);
  });
});

describe("anchors", () => {
  it("maps normalised anchors into world space", () => {
    near(anchorToWorld(SQUARE, { x: 0.5, y: 0 }), 50, 0);
    near(anchorToWorld(SQUARE, { x: 1, y: 0.5 }), 100, 50);
    near(anchorToWorld(SQUARE, { x: 0, y: 1 }), 0, 100);
  });

  it("honours rotation of the owning box", () => {
    // Top-centre of a box rotated 90° lands at the middle of the right side.
    near(anchorToWorld(SQUARE, { x: 0.5, y: 0 }, 90), 100, 50);
  });

  it("worldToAnchor is the inverse of anchorToWorld", () => {
    const box: Box = { x: 10, y: 20, width: 80, height: 40 };
    const anchor = { x: 0.25, y: 0.75 };
    const world = anchorToWorld(box, anchor, 35);
    const back = worldToAnchor(box, world, 35);
    near(back, anchor.x, anchor.y);
  });
});

describe("shape boundaries", () => {
  it("casts a rect ray to its edge", () => {
    near(boundaryPoint("rect", SQUARE, { x: 200, y: 50 }), 100, 50);
    near(boundaryPoint("rect", SQUARE, { x: 50, y: -80 }), 50, 0);
  });

  it("casts an ellipse ray onto the ellipse", () => {
    near(boundaryPoint("ellipse", SQUARE, { x: 300, y: 50 }), 100, 50);
    // 45°-ish ray: lands on the curve, not the bounding box corner.
    const p = boundaryPoint("ellipse", SQUARE, { x: 200, y: 200 });
    const c = { x: 50, y: 50 };
    expect(((p.x - c.x) / 50) ** 2 + ((p.y - c.y) / 50) ** 2).toBeCloseTo(1, 3);
  });

  it("casts a diamond ray onto the diamond", () => {
    near(boundaryPoint("diamond", SQUARE, { x: 50, y: 300 }), 50, 100);
    near(boundaryPoint("diamond", SQUARE, { x: 300, y: 50 }), 100, 50);
  });

  it("casts a triangle ray onto the apex-up triangle", () => {
    near(boundaryPoint("triangle", SQUARE, { x: 50, y: -100 }), 50, 0);
    near(boundaryPoint("triangle", SQUARE, { x: 300, y: 50 }), 75, 50);
  });

  it("applies rotation around the box centre", () => {
    const box: Box = { x: 0, y: 0, width: 100, height: 50 };
    const right = boundaryPoint("rect", box, { x: 1000, y: 25 }); // (100, 25)
    // After a 90° rotation the world-right ray enters the local *top* edge,
    // which now sits at x = 75 (the rotated rect spans x ∈ [25, 75]).
    const rotated = boundaryPoint("rect", box, { x: 1000, y: 25 }, 90);
    near(rotated, 75, 25);
    expect(distance(right, rotated)).toBeGreaterThan(1);
  });
});

describe("pointInsideShape", () => {
  const box: Box = { x: 0, y: 0, width: 100, height: 50 };

  it("is rotation aware", () => {
    // Inside the unrotated box…
    expect(pointInsideShape("rect", box, { x: 90, y: 10 })).toBe(true);
    // …but outside once the box is rotated 90° (the point unrotates out).
    expect(pointInsideShape("rect", box, { x: 90, y: 10 }, 90)).toBe(false);
    // And a point outside the unrotated box comes inside after rotation.
    expect(pointInsideShape("rect", box, { x: 60, y: 60 })).toBe(false);
    expect(pointInsideShape("rect", box, { x: 60, y: 60 }, 90)).toBe(true);
  });

  it("handles ellipse and diamond interiors", () => {
    expect(pointInsideShape("ellipse", SQUARE, { x: 50, y: 50 })).toBe(true);
    expect(pointInsideShape("ellipse", SQUARE, { x: 99, y: 99 })).toBe(false);
    expect(pointInsideShape("diamond", SQUARE, { x: 50, y: 50 })).toBe(true);
    expect(pointInsideShape("diamond", SQUARE, { x: 95, y: 95 })).toBe(false);
  });
});

describe("arrowheads", () => {
  it("returns nothing for 'none' or a non-positive size", () => {
    expect(arrowhead("none", { x: 10, y: 0 }, { x: 0, y: 0 }, 10)).toBeNull();
    expect(arrowhead("triangle", { x: 10, y: 0 }, { x: 0, y: 0 }, 0)).toBeNull();
  });

  it("places the tip at the endpoint, pointing away from the path", () => {
    const head = arrowhead("triangle", { x: 100, y: 0 }, { x: 0, y: 0 }, 10);
    expect(head).not.toBeNull();
    const nums = (head as { d: string }).d.match(/-?\d+(\.\d+)?/g)!.map(Number);
    // First pair is the tip; the base sits `size` units *behind* it (−x).
    expect(nums[0]).toBe(100);
    expect(nums[1]).toBe(0);
    expect(Math.max(...nums.filter((_, i) => i % 2 === 0))).toBe(100);
    expect(nums[2]).toBe(90);
    expect(Math.min(...nums.filter((_, i) => i % 2 === 0))).toBe(90);
  });

  it("marks filled heads as filled", () => {
    expect(arrowhead("filled", { x: 10, y: 0 }, { x: 0, y: 0 }, 8)?.fill).toBe(true);
    expect(arrowhead("triangle", { x: 10, y: 0 }, { x: 0, y: 0 }, 8)?.fill).toBe(false);
    expect(arrowhead("open", { x: 10, y: 0 }, { x: 0, y: 0 }, 8)?.fill).toBe(false);
    expect(arrowhead("circle", { x: 10, y: 0 }, { x: 0, y: 0 }, 8)?.fill).toBe(true);
    expect(arrowhead("diamond", { x: 10, y: 0 }, { x: 0, y: 0 }, 8)?.fill).toBe(true);
  });

  it("degrades gracefully on a zero-length direction", () => {
    const head = arrowhead("triangle", { x: 5, y: 5 }, { x: 5, y: 5 }, 10);
    expect(head).not.toBeNull();
    expect(head?.d.startsWith("M 5 5")).toBe(true);
  });
});

describe("dash patterns", () => {
  it("returns the documented pattern per line type", () => {
    expect(dashArray("solid", 2)).toBeUndefined();
    expect(dashArray("dashed", 2)).toEqual([8, 6]);
    expect(dashArray("dotted", 2)).toEqual([2, 6]);
    expect(dashArray("dash-dot", 2)).toEqual([8, 6, 2, 6]);
    expect(dashArray("custom", 2, [1, 2, 3])).toEqual([1, 2, 3]);
    expect(dashArray("custom", 2)).toEqual([8, 6]);
  });

  it("scales with stroke width and never returns zero-length dashes", () => {
    expect(dashArray("dashed", 4)).toEqual([16, 12]);
    expect(dashArray("custom", 1, [0, 0])?.every(v => v >= 0.5)).toBe(true);
  });
});

describe("segments", () => {
  it("drops zero-length pieces when building a polyline", () => {
    const segs = polylineSegments([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]);
    expect(segs).toHaveLength(1);
    expect(segs[0].kind).toBe("line");
  });

  it("keeps two-point paths straight but curves longer ones", () => {
    expect(smoothSegments([{ x: 0, y: 0 }, { x: 10, y: 0 }])[0].kind).toBe("line");
    const three = smoothSegments([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ]);
    expect(three).toHaveLength(2);
    expect(three.every(s => s.kind === "cubic")).toBe(true);
  });

  it("serialises to an SVG path", () => {
    const d = segmentsToD(polylineSegments([
      { x: 0, y: 0 },
      { x: 10, y: 5 },
    ]));
    expect(d).toBe("M 0 0 L 10 5");
  });

  it("evaluates cubic endpoints exactly", () => {
    const from = { x: 0, y: 0 };
    const c1 = { x: 10, y: 20 };
    const c2 = { x: 30, y: 20 };
    const to = { x: 40, y: 0 };
    near(cubicPoint(from, c1, c2, to, 0), 0, 0);
    near(cubicPoint(from, c1, c2, to, 1), 40, 0);
  });
});

describe("elbow routing", () => {
  const axisAligned = (points: Point[]): boolean =>
    points.every((p, i) => {
      if (i === 0) return true;
      const prev = points[i - 1];
      return Math.abs(p.x - prev.x) < 1e-6 || Math.abs(p.y - prev.y) < 1e-6;
    });

  it("produces only horizontal/vertical legs between its endpoints", () => {
    const pts = elbowWaypoints({ x: 0, y: 0 }, null, [], { x: 200, y: 100 }, null, "h");
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 200, y: 100 });
    expect(axisAligned(pts)).toBe(true);
    expect(pts.length).toBeGreaterThan(2); // at least one real bend
  });

  it("departs attached endpoints along their normal", () => {
    const pts = elbowWaypoints(
      { x: 100, y: 50 },
      { x: 1, y: 0 }, // leaving from the right side → horizontal stub first
      [],
      { x: 300, y: 50 },
      { x: -1, y: 0 },
      "h",
    );
    expect(pts[1]).toEqual({ x: 116, y: 50 });
    expect(axisAligned(pts)).toBe(true);
  });

  it("routes through manual waypoints", () => {
    const pts = elbowWaypoints(
      { x: 0, y: 0 },
      null,
      [{ x: 50, y: 80 }],
      { x: 200, y: 0 },
      null,
      "h",
    );
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 200, y: 0 });
    expect(pts.some(p => p.x === 50 && p.y === 80)).toBe(true);
    expect(axisAligned(pts)).toBe(true);
  });
});

describe("sampling and queries", () => {
  it("densifies segments and maps anchors to sample indices", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ];
    const sampled = sampleSegments(polylineSegments(points), points);
    expect(sampled.points).toHaveLength(9);
    expect(sampled.boundaries).toEqual([0, 8]);
    expect(sampled.boundaries).toHaveLength(points.length);
  });

  it("finds a point by arc-length position", () => {
    const mid = pointAlongPoints([{ x: 0, y: 0 }, { x: 100, y: 0 }], 0.5);
    near(mid.point, 50, 0);
    near(pointAlongPoints([{ x: 0, y: 0 }, { x: 100, y: 0 }], 0).point, 0, 0);
    near(pointAlongPoints([{ x: 0, y: 0 }, { x: 100, y: 0 }], 1).point, 100, 0);
  });

  it("finds the nearest sample", () => {
    const hit = nearestOnPoints([{ x: 0, y: 0 }, { x: 100, y: 0 }], { x: 80, y: 10 });
    expect(hit.index).toBe(1);
    near(hit.point, 100, 0);
  });

  it("computes tight bounding boxes", () => {
    const b = bboxOfPoints([{ x: 10, y: 20 }, { x: 30, y: 5 }]);
    expect(b).toEqual({ x: 10, y: 5, width: 20, height: 15 });
    expect(bboxOfPoints([])).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });
});
