/**
 * Undo/redo stack tests: one entry per logical action, redo invalidation when
 * a new change lands, bounded depth, and a full connector-editing session
 * walked backwards and forwards.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_HISTORY,
  commitHistory,
  emptyHistory,
  redoHistory,
  undoHistory,
} from "../history";

type Doc = { nodes: string[] };

describe("history basics", () => {
  it("starts empty", () => {
    expect(emptyHistory<Doc>()).toEqual({ stack: [], index: -1 });
  });

  it("the first commit seeds the pre-change baseline", () => {
    const s0: Doc = { nodes: [] };
    const s1: Doc = { nodes: ["p"] };
    const h = commitHistory(emptyHistory<Doc>(), s0, s1);
    expect(h.stack).toEqual([s0, s1]);
    expect(h.index).toBe(1);
  });

  it("undo walks back and redo replays", () => {
    const s0: Doc = { nodes: [] };
    const s1: Doc = { nodes: ["p"] };
    let h = commitHistory(emptyHistory<Doc>(), s0, s1);
    h = commitHistory(h, s1, { nodes: ["p", "q"] });

    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(s1);
    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(s0);
    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(s0); // no-op at the start

    h = redoHistory(h);
    expect(h.stack[h.index]).toBe(s1);
    h = redoHistory(h);
    expect(h.stack[h.index]).toEqual({ nodes: ["p", "q"] });
    h = redoHistory(h);
    expect(h.stack[h.index]).toEqual({ nodes: ["p", "q"] }); // no-op at the end
  });

  it("discards the redo tail once a new change is committed", () => {
    let h = commitHistory(emptyHistory<number>(), 0, 1);
    h = commitHistory(h, 1, 2);
    h = undoHistory(h); // back to 1, redo holds 2
    h = commitHistory(h, 1, 9);
    expect(h.stack).toEqual([0, 1, 9]);
    expect(h.index).toBe(2);
    expect(redoHistory(h)).toBe(h); // nothing to redo any more
  });

  it("caps the stack at max entries, dropping the oldest", () => {
    let h = emptyHistory<number>();
    for (let i = 0; i < 10; i++) h = commitHistory(h, i, i + 1, 3);
    expect(h.stack).toEqual([8, 9, 10]);
    expect(h.index).toBe(2);
    // Undo still walks the surviving window.
    expect(undoHistory(h).stack[undoHistory(h).index]).toBe(9);
  });

  it("defaults to the shared 50-entry limit", () => {
    expect(MAX_HISTORY).toBe(50);
    let h = emptyHistory<number>();
    for (let i = 0; i < 60; i++) h = commitHistory(h, i, i + 1);
    expect(h.stack).toHaveLength(50);
    expect(h.stack[0]).toBe(11); // entries 0..10 fell off
  });
});

describe("array-valued states (the canvas case)", () => {
  it("stores each snapshot as ONE entry — concat must not flatten it", () => {
    const s0 = ["a", "b"];
    const s1 = ["a", "b", "c"];
    const h = commitHistory(emptyHistory<string[]>(), s0, s1);

    // Regression: `base.concat(next)` spliced the nodes into the stack, so
    // `stack[index]` was a node and undo replaced the whole list with it.
    expect(h.stack).toHaveLength(2);
    expect(h.stack[0]).toBe(s0);
    expect(h.stack[1]).toBe(s1);
    expect(Array.isArray(h.stack[1])).toBe(true);

    const undone = undoHistory(h);
    expect(undone.stack[undone.index]).toEqual(["a", "b"]);
    const redone = redoHistory(undone);
    expect(redone.stack[redone.index]).toEqual(["a", "b", "c"]);

    const h2 = commitHistory(h, s1, ["a", "b", "c", "d"]);
    expect(h2.stack).toHaveLength(3);
    expect(h2.stack[2]).toEqual(["a", "b", "c", "d"]);
  });

  it("caps array stacks by snapshot count, not by element count", () => {
    let h = emptyHistory<string[]>();
    for (let i = 0; i < 5; i++) h = commitHistory(h, ["n", String(i)], ["n", String(i), "x"], 3);
    expect(h.stack).toHaveLength(3);
    expect(h.stack[h.index]).toEqual(["n", "4", "x"]);
    expect(undoHistory(h).stack[undoHistory(h).index]).toEqual(["n", "3", "x"]);
  });
});

describe("connector editing session", () => {
  it("undoes and redoes create → attach → style → routing one step at a time", () => {
    const baseline: Doc = { nodes: [] };
    const created: Doc = { nodes: ["connector"] };
    const attached: Doc = { nodes: ["connector:attached"] };
    const styled: Doc = { nodes: ["connector:attached:dashed"] };
    const routed: Doc = { nodes: ["connector:attached:dashed:elbow"] };

    let h = emptyHistory<Doc>();
    h = commitHistory(h, baseline, created);
    h = commitHistory(h, created, attached);
    h = commitHistory(h, attached, styled);
    h = commitHistory(h, styled, routed);
    expect(h.stack).toHaveLength(5); // baseline + 4 actions

    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(styled); // routing conversion undone
    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(attached); // style undone
    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(created); // attachment undone
    h = undoHistory(h);
    expect(h.stack[h.index]).toBe(baseline); // connector creation undone

    h = redoHistory(h);
    expect(h.stack[h.index]).toBe(created);
    h = redoHistory(h);
    h = redoHistory(h);
    h = redoHistory(h);
    expect(h.stack[h.index]).toBe(routed);
  });
});
