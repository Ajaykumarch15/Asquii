/** Canvas API client — per-project infinite canvases backed by the FastAPI service. */
import { apiDelete, apiFetch, apiGet, apiPatch, apiPost } from "./client";
import type { Canvas, CanvasNode, CanvasViewport } from "../../modules/canvas/model";

export type ApiCanvasViewport = { x: number; y: number; zoom: number };

export type ApiCanvasNode = {
  id: string;
  canvas_id: string;
  workspace_id: string;
  project_id: string;
  type: CanvasNode["type"];
  x: number;
  y: number;
  width: number;
  height: number;
  // Added in migration 0008; optional so older servers still hydrate.
  rotation?: number | null;
  z_index?: number | null;
  locked?: boolean | null;
  visible?: boolean | null;
  data?: Record<string, unknown> | null;
  text: string;
  color: string;
  created_at: string;
  updated_at: string;
};

export type ApiCanvas = {
  id: string;
  workspace_id: string;
  project_id: string;
  created_by: string;
  name: string;
  viewport: ApiCanvasViewport;
  nodes: ApiCanvasNode[];
  created_at: string;
  updated_at: string;
};

const base = (workspaceId: string, projectId: string) =>
  `/workspaces/${workspaceId}/projects/${projectId}/canvases`;

function toNode(row: ApiCanvasNode): CanvasNode {
  return {
    id: row.id,
    type: row.type ?? "note",
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    // Geometry / behaviour fields were added in migration 0008; default them so
    // canvases served by an older backend still hydrate cleanly.
    rotation: typeof row.rotation === "number" ? row.rotation : 0,
    z_index: typeof row.z_index === "number" ? row.z_index : 0,
    locked: typeof row.locked === "boolean" ? row.locked : false,
    visible: typeof row.visible === "boolean" ? row.visible : true,
    data: row.data && typeof row.data === "object" ? row.data : {},
    color: row.color,
    text: row.text,
  };
}

function toCanvas(row: ApiCanvas): Canvas {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    viewport: { x: row.viewport.x, y: row.viewport.y, zoom: row.viewport.zoom },
    nodes: row.nodes.map(toNode),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* ------------------------------ canvases ------------------------------ */

export async function listCanvases(token: string, workspaceId: string, projectId: string): Promise<Canvas[]> {
  const rows = await apiGet<ApiCanvas[]>(base(workspaceId, projectId), token);
  return rows.map(toCanvas);
}

export async function getCanvas(token: string, workspaceId: string, projectId: string, canvasId: string): Promise<Canvas> {
  const row = await apiGet<ApiCanvas>(`${base(workspaceId, projectId)}/${canvasId}`, token);
  return toCanvas(row);
}

export async function createCanvas(token: string, workspaceId: string, projectId: string, name: string): Promise<Canvas> {
  const row = await apiPost<ApiCanvas>(base(workspaceId, projectId), { name }, token);
  return toCanvas(row);
}

export async function renameCanvas(token: string, workspaceId: string, projectId: string, canvasId: string, name: string): Promise<Canvas> {
  const row = await apiPatch<ApiCanvas>(`${base(workspaceId, projectId)}/${canvasId}`, { name }, token);
  return toCanvas(row);
}

export async function updateCanvasViewport(
  token: string, workspaceId: string, projectId: string, canvasId: string, viewport: CanvasViewport,
): Promise<Canvas> {
  const row = await apiPatch<ApiCanvas>(`${base(workspaceId, projectId)}/${canvasId}`, { viewport }, token);
  return toCanvas(row);
}

export async function deleteCanvas(token: string, workspaceId: string, projectId: string, canvasId: string): Promise<void> {
  await apiDelete(`${base(workspaceId, projectId)}/${canvasId}`, token);
}

/* ----------------------------- canvas nodes ---------------------------- */

export async function createNode(
  token: string, workspaceId: string, projectId: string, canvasId: string, node: CanvasNode,
): Promise<CanvasNode> {
  const row = await apiPost<ApiCanvasNode>(`${base(workspaceId, projectId)}/${canvasId}/nodes`, {
    id: node.id,
    type: node.type,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    rotation: node.rotation,
    z_index: node.z_index,
    locked: node.locked,
    visible: node.visible,
    data: node.data,
    text: node.text,
    color: node.color,
  }, token);
  return toNode(row);
}

/** Fields the server accepts on PATCH; must mirror backend `CanvasNodeUpdate`. */
const MUTABLE_NODE_FIELDS = [
  "x",
  "y",
  "width",
  "height",
  "rotation",
  "z_index",
  "locked",
  "visible",
  "data",
  "text",
  "color",
] as const;

type MutableNodeField = (typeof MUTABLE_NODE_FIELDS)[number];

export async function updateNode(
  token: string, workspaceId: string, projectId: string, canvasId: string, nodeId: string, patch: Partial<CanvasNode>,
): Promise<CanvasNode> {
  // Backend CanvasNodeUpdate forbids extra fields; send only mutable keys.
  const body: Partial<Pick<CanvasNode, MutableNodeField>> = {};
  for (const key of MUTABLE_NODE_FIELDS) {
    if (key in patch && patch[key] !== undefined) body[key] = patch[key] as never;
  }
  const row = await apiPatch<ApiCanvasNode>(`${base(workspaceId, projectId)}/${canvasId}/nodes/${nodeId}`, body, token);
  return toNode(row);
}

export async function deleteNode(token: string, workspaceId: string, projectId: string, canvasId: string, nodeId: string): Promise<void> {
  await apiDelete(`${base(workspaceId, projectId)}/${canvasId}/nodes/${nodeId}`, token);
}

export const canvasApi = {
  listCanvases, getCanvas, createCanvas, renameCanvas, updateCanvasViewport, deleteCanvas,
  createNode, updateNode, deleteNode,
};

// re-export apiFetch for callers needing custom paths
export { apiFetch };
