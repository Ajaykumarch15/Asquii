import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Brush, PenTool, Plus, Trash2, X } from "lucide-react";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { createCanvas, loadCanvases, saveCanvases, type Canvas } from "./model";
import "./canvas.css";

/**
 * Per-project infinite canvases. Canvases are scoped to `projectId`: the list
 * only shows this project's canvases, new canvases are created inside this
 * project, and deletes only affect this project. All canvases across projects
 * share one localStorage array; persistence writes the full set back.
 */
export function CanvasPage({ projectId }: { projectId: string }) {
  const [canvases, setCanvases] = useState<Canvas[]>(() => loadCanvases());
  const [openId, setOpenId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Persist on every change (create / rename / edit / delete / viewport).
  useEffect(() => { saveCanvases(canvases); }, [canvases]);

  // Only this project's canvases are shown.
  const projectCanvases = useMemo(
    () => canvases.filter(c => c.projectId === projectId),
    [canvases, projectId],
  );

  const openCanvas = useMemo(() => canvases.find(c => c.id === openId && c.projectId === projectId) ?? null, [canvases, openId, projectId]);

  // Switching projects closes any open canvas.
  useEffect(() => { setOpenId(null); setConfirmDeleteId(null); }, [projectId]);

  /* ------------------------- canvas create ------------------------ */

  const createNewCanvas = () => {
    const canvas = createCanvas(draftName, projectId);
    setCanvases(prev => [canvas, ...prev]);
    setDraftName("");
    setOpenId(canvas.id); // open the fresh canvas immediately
  };

  /* ------------------------- canvas rename ------------------------ */

  const renameCanvas = (id: string, name: string) => {
    setCanvases(prev => prev.map(c => (c.id === id ? { ...c, name: name.trim() || c.name, updatedAt: new Date().toISOString() } : c)));
  };

  /* ------------------------- canvas delete ------------------------ */

  const deleteCanvas = (id: string) => {
    setCanvases(prev => prev.filter(c => c.id !== id));
    setConfirmDeleteId(null);
    setOpenId(prev => (prev === id ? null : prev));
  };

  /* ------------------------- canvas update ------------------------ */

  const updateCanvas = (id: string, updater: (prev: Canvas) => Canvas) => {
    setCanvases(prev => prev.map(c => (c.id === id ? updater(c) : c)));
  };

  /* ----------------------------- render --------------------------- */

  if (openCanvas) {
    return (
      <div className="canvas-page">
        <header className="canvas-page-header">
          <button type="button" className="canvas-back" onClick={() => setOpenId(null)} aria-label="Back to canvases">
            <ArrowLeft size={16} />
          </button>
          <input
            className="canvas-title-input"
            value={openCanvas.name}
            onChange={e => renameCanvas(openCanvas.id, e.target.value)}
            aria-label="Canvas name"
          />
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
      <header className="canvas-list-header">
        <div>
          <h1 className="canvas-list-title"><Brush size={20} /> Canvas</h1>
          <p className="canvas-list-sub">Infinite canvases for freeform thinking. Create a canvas, pan and zoom, drop notes, shapes and connectors — and delete canvases you no longer need.</p>
        </div>
      </header>

      {/* Create canvas */}
      <form
        className="canvas-create"
        onSubmit={e => { e.preventDefault(); createNewCanvas(); }}
      >
        <PenTool size={16} className="canvas-create-icon" />
        <input
          className="canvas-create-input"
          placeholder="Name a new canvas…"
          value={draftName}
          onChange={e => setDraftName(e.target.value)}
          aria-label="New canvas name"
        />
        <button type="submit" className="canvas-create-btn"><Plus size={15} /> Create canvas</button>
      </form>

      {/* Canvas list */}
      {projectCanvases.length === 0 ? (
        <div className="canvas-empty">
          <Brush size={28} />
          <p>No canvases yet in this project. Create your first infinite canvas above.</p>
        </div>
      ) : (
        <ul className="canvas-grid-list">
          {projectCanvases.map(canvas => (
            <li key={canvas.id} className="canvas-card">
              <button type="button" className="canvas-card-open" onClick={() => setOpenId(canvas.id)}>
                <span className="canvas-card-name">{canvas.name}</span>
                <span className="canvas-card-meta">{canvas.nodes.length} {canvas.nodes.length === 1 ? "node" : "nodes"}</span>
                <span className="canvas-card-date">Updated {new Date(canvas.updatedAt).toLocaleDateString()}</span>
              </button>
              <button type="button" className="canvas-card-delete" onClick={() => setConfirmDeleteId(canvas.id)} title={`Delete ${canvas.name}`} aria-label={`Delete canvas ${canvas.name}`}>
                <Trash2 size={15} />
              </button>
              {confirmDeleteId === canvas.id && (
                <DeleteConfirm name={canvas.name} onCancel={() => setConfirmDeleteId(null)} onConfirm={() => deleteCanvas(canvas.id)} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DeleteConfirm({ name, onCancel, onConfirm }: { name: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="canvas-confirm" role="dialog" aria-modal="true" aria-label={`Delete canvas ${name}`}>
      <div className="canvas-confirm-card">
        <button type="button" className="canvas-confirm-close" onClick={onCancel} aria-label="Cancel"><X size={14} /></button>
        <p className="canvas-confirm-title">Delete “{name}”?</p>
        <p className="canvas-confirm-text">This permanently removes the canvas and everything on it. This can’t be undone.</p>
        <div className="canvas-confirm-actions">
          <button type="button" className="canvas-confirm-cancel" onClick={onCancel}>Cancel</button>
          <button type="button" className="canvas-confirm-delete" onClick={onConfirm}><Trash2 size={14} /> Delete canvas</button>
        </div>
      </div>
    </div>
  );
}

