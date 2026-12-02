/**
 * Infinite canvas data model + persistence.
 *
 * A `Canvas` is an infinite, pan/zoom-able workspace holding `CanvasNode`s in
 * world coordinates. Canvases are persisted in localStorage (prototype mode),
 * keyed separately from the app's main `asquii.prototype.*` store so creating
 * and deleting canvases never touches workspace/project data.
 */

export type CanvasViewport = { x: number; y: number; zoom: number };

export const CANVAS_NODE_TYPES = [
  "note",
  "text",
  "rectangle",
  "circle",
  "diamond",
  "triangle",
  "line",
  "connector",
  "image",
  "frame",
] as const;

export type CanvasNodeType = (typeof CANVAS_NODE_TYPES)[number];

/** Human labels for the shape/text tool palette. */
export const NODE_TYPE_LABELS: Record<CanvasNodeType, string> = {
  note: "Sticky note",
  text: "Text",
  rectangle: "Rectangle",
  circle: "Ellipse",
  diamond: "Diamond",
  triangle: "Triangle",
  line: "Line",
  connector: "Connector",
  image: "Image",
  frame: "Frame",
};

/** Default world-space size for each primitive. */
export const NODE_DEFAULT_SIZE: Record<CanvasNodeType, { width: number; height: number }> = {
  note: { width: 200, height: 160 },
  text: { width: 220, height: 60 },
  rectangle: { width: 200, height: 140 },
  circle: { width: 160, height: 160 },
  diamond: { width: 160, height: 160 },
  triangle: { width: 160, height: 140 },
  line: { width: 200, height: 8 },
  connector: { width: 8, height: 8 },
  image: { width: 240, height: 160 },
  frame: { width: 480, height: 320 },
};

export type CanvasNode = {
  id: string;
  type: CanvasNodeType;
  /** World-space position of the node's top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Rotation in degrees (clockwise); 0 = upright. */
  rotation: number;
  /** Z-index for layering; higher = rendered on top. */
  z_index: number;
  /** When true, the node cannot be selected or moved. */
  locked: boolean;
  /** When true, the node is hidden from view but persists. */
  visible: boolean;
  /** Node‑specific free‑form data (e.g. font size, connector endpoints). */
  data: Record<string, unknown>;
  /** Accent color key from NOTE_COLORS (only used when type === "note"). */
  color: string;
  /** Text content (only used when type === "note" or type === "text"). */
  text: string;
};

export type Canvas = {
  id: string;
  /** Owning project id; canvases are scoped per project. */
  projectId: string;
  name: string;
  viewport: CanvasViewport;
  nodes: CanvasNode[];
  createdAt: string;
  updatedAt: string;
};

export const NOTE_COLORS: { key: string; label: string; value: string }[] = [
  { key: "yellow", label: "Yellow", value: "#fef3c7" },
  { key: "pink", label: "Pink", value: "#fce7f3" },
  { key: "blue", label: "Blue", value: "#dbeafe" },
  { key: "green", label: "Green", value: "#dcfce7" },
  { key: "purple", label: "Purple", value: "#ede9fe" },
  { key: "gray", label: "Gray", value: "#f1f5f9" },
];

export const DEFAULT_NOTE_COLOR = NOTE_COLORS[0].key;

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const DEFAULT_ZOOM = 1;

export const DEFAULT_NODE_WIDTH = 200;
export const DEFAULT_NODE_HEIGHT = 160;

const STORAGE_KEY = "asquii.canvases.v1";

export function createId(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Convert client / screen coordinates to world coordinates given a viewport. */
export function screenToWorld(vp: CanvasViewport, clientX: number, clientY: number): { x: number; y: number } {
  return { x: (clientX - vp.x) / vp.zoom, y: (clientY - vp.y) / vp.zoom };
}

/** Convert world coordinates to client / screen coordinates given a viewport. */
export function worldToScreen(vp: CanvasViewport, worldX: number, worldY: number): { x: number; y: number } {
  return { x: worldX * vp.zoom + vp.x, y: worldY * vp.zoom + vp.y };
}

export function noteColorValue(key: string): string {
  return NOTE_COLORS.find(c => c.key === key)?.value ?? NOTE_COLORS[0].value;
}

/** Create a brand-new, empty canvas inside a project. */
export function createCanvas(name: string, projectId: string): Canvas {
  const now = new Date().toISOString();
  return {
    id: createId("canvas"),
    projectId,
    name: name.trim() || "Untitled canvas",
    viewport: { x: 0, y: 0, zoom: DEFAULT_ZOOM },
    nodes: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createNodeOfType(
  type: CanvasNodeType,
  x: number,
  y: number,
  overrides: Partial<CanvasNode> = {},
): CanvasNode {
  const size = NODE_DEFAULT_SIZE[type] ?? { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT };
  return {
    id: createId(type === "note" ? "note" : type),
    type,
    x,
    y,
    width: size.width,
    height: size.height,
    rotation: 0,
    z_index: 0,
    locked: false,
    visible: true,
    data: {},
    color: DEFAULT_NOTE_COLOR,
    text: "",
    ...overrides,
  };
}

/** Backwards-compatible sticky-note factory. */
export function createNote(x: number, y: number, text = ""): CanvasNode {
  return createNodeOfType("note", x, y, {
    width: DEFAULT_NODE_WIDTH,
    height: DEFAULT_NODE_HEIGHT,
    text,
  });
}

function normalizeCanvas(value: unknown): Canvas | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Partial<Canvas>;
  if (typeof c.id !== "string" || typeof c.name !== "string") return null;
  const vp = (c.viewport ?? {}) as Partial<CanvasViewport>;
  const viewport: CanvasViewport = {
    x: Number.isFinite(vp.x) ? (vp.x as number) : 0,
    y: Number.isFinite(vp.y) ? (vp.y as number) : 0,
    zoom: clampZoom(typeof vp.zoom === "number" ? vp.zoom : DEFAULT_ZOOM),
  };
  const nodes = Array.isArray(c.nodes)
    ? c.nodes
        .map(normalizeNode)
        .filter((n): n is CanvasNode => n !== null)
    : [];
  return {
    id: c.id,
    projectId: typeof c.projectId === "string" ? c.projectId : "",
    name: c.name,
    viewport,
    nodes,
    createdAt: typeof c.createdAt === "string" ? c.createdAt : new Date().toISOString(),
    updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : new Date().toISOString(),
  };
}

function normalizeNode(value: unknown): CanvasNode | null {
  if (!value || typeof value !== "object") return null;
  const n = value as Partial<CanvasNode>;
  if (typeof n.id !== "string") return null;
  const type: CanvasNodeType =
    typeof n.type === "string" && (CANVAS_NODE_TYPES as readonly string[]).includes(n.type)
      ? (n.type as CanvasNodeType)
      : "note";
  return {
    id: n.id,
    type,
    x: Number.isFinite(n.x) ? (n.x as number) : 0,
    y: Number.isFinite(n.y) ? (n.y as number) : 0,
    width: Number.isFinite(n.width) && (n.width as number) > 0 ? (n.width as number) : DEFAULT_NODE_WIDTH,
    height: Number.isFinite(n.height) && (n.height as number) > 0 ? (n.height as number) : DEFAULT_NODE_HEIGHT,
    rotation: typeof n.rotation === "number" ? n.rotation : 0,
    z_index: typeof n.z_index === "number" ? n.z_index : 0,
    locked: typeof n.locked === "boolean" ? n.locked : false,
    visible: typeof n.visible === "boolean" ? n.visible : true,
    data: typeof n.data === "object" && n.data !== null ? n.data : {},
    color: typeof n.color === "string" ? n.color : DEFAULT_NOTE_COLOR,
    text: typeof n.text === "string" ? n.text : "",
  };
}

export function loadCanvases(): Canvas[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeCanvas).filter((c): c is Canvas => c !== null);
  } catch {
    return [];
  }
}

export function saveCanvases(canvases: Canvas[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(canvases));
  } catch {
    /* Storage full / unavailable — state still applies this session. */
  }
}
