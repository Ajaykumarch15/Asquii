/**
 * Signed-in infinite canvas, persisted to the backend per project.
 *
 * Mirrors `CanvasPage` (anonymous localStorage mode) but stores canvases and
 * nodes through `canvasApi`. Local state updates are optimistic; remote writes
 * are best-effort and surfaced via a transient error banner. Canvas delete is
 * server-side with a confirmation dialog.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Brush, PenTool, Plus, Trash2 } from "lucide-react";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { DeleteConfirm } from "./CanvasPage";
import { canvasApi } from "../../lib/api/canvas";
import { friendlyError } from "../../lib/api/client";
import { createCanvas as newCanvas, type Canvas, type CanvasNode } from "./model";
import "./canvas.css";

type Props = {
  workspaceId: string;
  projectId: string;
  getAccessToken: () => Promise<string | null>;
};

const NODE_FIELDS = [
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

export function RealCanvasPage({ workspaceId, projectId, getAccessToken }: Props) {
  const [canvases, setCanvases] = useState<Canvas[]>([]);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const canvasesRef = useRef(canvases);
  const syncedRef = useRef<Map<string, Canvas>>(new Map());
  const syncTimers = useRef<Map<string, number>>(new Map());
  canvasesRef.current = canvases;

  const reportError = useCallback((err: unknown, fallback: string) => {
    const f = friendlyError(err, fallback);
    setError(`${f.title}: ${f.message}`);
  }, []);

  /* ------------------------------ load ------------------------------- */

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    void (async () => {
      const token = await getAccessToken();
      if (!token) { if (!disposed) { setLoading(false); } return; }
      try {
        const rows = await canvasApi.listCanvases(token, workspaceId, projectId);
        if (!disposed) { setCanvases(rows); syncedRef.current = new Map(rows.map(c => [c.id, c])); setError(null); }
      } catch (err) {
        if (!disposed) reportError(err, "Could not load canvases");
      } finally {
        if (!disposed) setLoading(false);
      }
    })();
    return () => { disposed = true; };
  }, [workspaceId, projectId, getAccessToken, reloadToken, reportError]);

  // Switching projects closes any open canvas.
  useEffect(() => { setOpenId(null); setConfirmDeleteId(null); }, [projectId]);

  const openCanvas = useMemo(() => canvases.find(c => c.id === openId) ?? null, [canvases, openId]);

  /* ------------------------------ create ----------------------------- */

  const createNewCanvas = useCallback(async () => {
    const name = draftName.trim() || "Untitled canvas";
    const token = await getAccessToken();
    if (!token) { setError("Sign-in session ended. Please sign in again."); return; }
    try {
      const created = await canvasApi.createCanvas(token, workspaceId, projectId, name);
      setCanvases(prev => [created, ...prev]);
      setDraftName("");
      setOpenId(created.id);
      setError(null);
    } catch (err) { reportError(err, "Could not create canvas"); }
  }, [draftName, workspaceId, projectId, getAccessToken, reportError]);

  /* ------------------------------ rename ----------------------------- */

  const renameCanvas = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    setCanvases(prev => prev.map(c => (c.id === id ? { ...c, name, updatedAt: new Date().toISOString() } : c)));
    void (async () => {
      const token = await getAccessToken();
      if (!token) return;
      try { await canvasApi.renameCanvas(token, workspaceId, projectId, id, trimmed || canvasesRef.current.find(c => c.id === id)?.name || "Untitled canvas"); }
      catch (err) { reportError(err, "Could not rename canvas"); }
    })();
  }, [workspaceId, projectId, getAccessToken, reportError]);

  /* ------------------------------ delete ----------------------------- */

  const deleteCanvas = useCallback((id: string) => {
    setCanvases(prev => prev.filter(c => c.id !== id));
    setConfirmDeleteId(null);
    setOpenId(prev => (prev === id ? null : prev));
    void (async () => {
      const token = await getAccessToken();
      if (!token) return;
      try { await canvasApi.deleteCanvas(token, workspaceId, projectId, id); }
      catch (err) { reportError(err, "Could not delete canvas"); setReloadToken(v => v + 1); }
    })();
  }, [workspaceId, projectId, getAccessToken, reportError]);

  /* ------------------------------ update ----------------------------- */

  const syncRemote = useCallback(async (id: string, prev: Canvas, next: Canvas) => {
    const token = await getAccessToken();
    if (!token) return;
    try {
      // canvas-level
      if (prev.name !== next.name) await canvasApi.renameCanvas(token, workspaceId, projectId, id, next.name.trim() || prev.name);
      if (prev.viewport.x !== next.viewport.x || prev.viewport.y !== next.viewport.y || prev.viewport.zoom !== next.viewport.zoom) {
        await canvasApi.updateCanvasViewport(token, workspaceId, projectId, id, next.viewport);
      }
      // node diffing
      const prevNodes = prev.nodes;
      const nextNodes = next.nodes;
      const nextIds = new Set(nextNodes.map(n => n.id));
      for (const p of prevNodes) if (!nextIds.has(p.id)) await canvasApi.deleteNode(token, workspaceId, projectId, id, p.id);
      for (const n of nextNodes) {
        const before = prevNodes.find(p => p.id === n.id);
        if (!before) { await canvasApi.createNode(token, workspaceId, projectId, id, n); continue; }
        const changed = NODE_FIELDS.some(k => before[k] !== n[k]);
        if (changed) {
          const patch: Partial<CanvasNode> = {};
          for (const k of NODE_FIELDS) if (before[k] !== n[k]) (patch as Record<string, unknown>)[k] = n[k];
          await canvasApi.updateNode(token, workspaceId, projectId, id, n.id, patch);
        }
      }
    } catch (err) { reportError(err, "Could not save canvas"); }
  }, [workspaceId, projectId, getAccessToken, reportError]);

  // Debounced remote sync: local state is instant; server sync trails ~300ms,
  // diffing last-synced snapshot -> latest local (coalesces pan/drag frames).
  const flushSync = useCallback(async (id: string) => {
    const local = canvasesRef.current.find(c => c.id === id);
    if (!local) return;
    const synced = syncedRef.current.get(id) ?? local;
    syncedRef.current.set(id, local);
    await syncRemote(id, synced, local);
  }, [syncRemote]);

  const scheduleSync = useCallback((id: string) => {
    const existing = syncTimers.current.get(id);
    if (existing) window.clearTimeout(existing);
    syncTimers.current.set(id, window.setTimeout(() => { void flushSync(id); }, 300));
  }, [flushSync]);

  const updateCanvas = useCallback((id: string, updater: (prev: Canvas) => Canvas) => {
    setCanvases(prevCanvases => {
      const current = prevCanvases.find(c => c.id === id);
      if (!current) return prevCanvases;
      const next = updater(current);
      return prevCanvases.map(c => (c.id === id ? next : c));
    });
    scheduleSync(id);
  }, [scheduleSync]);

  /* ------------------------------ render ----------------------------- */

  if (loading) return <div className="canvas-page"><p className="canvas-hint">Loading canvases…</p></div>;

  if (openCanvas) {
    return (
      <div className="canvas-page">
        {error && <div role="alert" className="ui-error-banner mb-3"><span className="flex-1">{error}</span></div>}
        <header className="canvas-page-header">
          <button type="button" className="canvas-back" onClick={() => setOpenId(null)} aria-label="Back to canvases"><ArrowLeft size={16} /></button>
          <input className="canvas-title-input" value={openCanvas.name} onChange={e => renameCanvas(openCanvas.id, e.target.value)} aria-label="Canvas name" />
          <span className="canvas-meta">{openCanvas.nodes.length} {openCanvas.nodes.length === 1 ? "node" : "nodes"}</span>
          <button type="button" className="canvas-delete-btn" onClick={() => setConfirmDeleteId(openCanvas.id)} title="Delete canvas" aria-label="Delete canvas">
            <Trash2 size={15} /> <span>Delete canvas</span>
          </button>
        </header>

        <InfiniteCanvas canvas={openCanvas} onUpdate={updater => updateCanvas(openCanvas.id, updater)} />

        {confirmDeleteId === openCanvas.id && (
          <DeleteConfirm name={openCanvas.name} onCancel={() => setConfirmDeleteId(null)} onConfirm={() => deleteCanvas(openCanvas.id)} />
        )}
      </div>
    );
  }

  return (
    <div className="canvas-page canvas-list-page">
      {error && <div role="alert" className="ui-error-banner mb-3"><span className="flex-1">{error}</span><button className="icon-button" onClick={() => setReloadToken(v => v + 1)}>Retry</button></div>}
      <header className="canvas-list-header">
        <div>
          <h1 className="canvas-list-title"><Brush size={20} /> Canvas</h1>
          <p className="canvas-list-sub">Infinite canvases for this project. Create a canvas, pan and zoom, drop notes, shapes and connectors — and delete canvases you no longer need.</p>
        </div>
      </header>

      <form className="canvas-create" onSubmit={e => { e.preventDefault(); void createNewCanvas(); }}>
        <PenTool size={16} className="canvas-create-icon" />
        <input className="canvas-create-input" placeholder="Name a new canvas…" value={draftName} onChange={e => setDraftName(e.target.value)} aria-label="New canvas name" />
        <button type="submit" className="canvas-create-btn"><Plus size={15} /> Create canvas</button>
      </form>

      {canvases.length === 0 ? (
        <div className="canvas-empty"><Brush size={28} /><p>No canvases yet in this project. Create your first infinite canvas above.</p></div>
      ) : (
        <ul className="canvas-grid-list">
          {canvases.map(canvas => (
            <li key={canvas.id} className="canvas-card">
              <button type="button" className="canvas-card-open" onClick={() => setOpenId(canvas.id)}>
                <span className="canvas-card-name">{canvas.name}</span>
                <span className="canvas-card-meta">{canvas.nodes.length} {canvas.nodes.length === 1 ? "node" : "nodes"}</span>
                <span className="canvas-card-date">Updated {new Date(canvas.updatedAt).toLocaleDateString()}</span>
              </button>
              <button type="button" className="canvas-card-delete" onClick={() => setConfirmDeleteId(canvas.id)} title={`Delete ${canvas.name}`} aria-label={`Delete canvas ${canvas.name}`}><Trash2 size={15} /></button>
              {confirmDeleteId === canvas.id && <DeleteConfirm name={canvas.name} onCancel={() => setConfirmDeleteId(null)} onConfirm={() => deleteCanvas(canvas.id)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// re-export helper for callers constructing canvases
export { newCanvas };

