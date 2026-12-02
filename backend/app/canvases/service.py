"""Transactional canvas and canvas-node operations."""

from __future__ import annotations

from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.canvas import CANVAS_NODE_TYPES, Canvas, CanvasNode
from app.projects.service import get_project_context, record_project_activity


def _context(db: Session, workspace_id: UUID, project_id: UUID, user_id: UUID, *, lock: bool):
    project, access = get_project_context(
        db, workspace_id, project_id, user_id, lock=lock, include_archived=True
    )
    if lock and project.archived_at is not None:
        raise HTTPException(status_code=409, detail="Archived projects are read-only")
    return project, access


def _require_collaborator(access) -> None:
    if not access.can_collaborate:
        raise HTTPException(status_code=403, detail="Project collaboration denied")


def _node_response(node: CanvasNode) -> dict[str, object]:
    return {
        "id": node.id,
        "canvas_id": node.canvas_id,
        "workspace_id": node.workspace_id,
        "project_id": node.project_id,
        "type": node.type,
        "x": node.x,
        "y": node.y,
        "width": node.width,
        "height": node.height,
        "rotation": node.rotation,
        "z_index": node.z_index,
        "locked": node.locked,
        "visible": node.visible,
        "data": node.data or {},
        "text": node.text,
        "color": node.color,
        "created_at": node.created_at,
        "updated_at": node.updated_at,
    }


def _canvas_response(db: Session, canvas: Canvas) -> dict[str, object]:
    nodes = db.scalars(
        select(CanvasNode)
        .where(CanvasNode.canvas_id == canvas.id)
        .order_by(CanvasNode.z_index, CanvasNode.created_at, CanvasNode.id)
    ).all()
    return {
        "id": canvas.id,
        "workspace_id": canvas.workspace_id,
        "project_id": canvas.project_id,
        "created_by": canvas.created_by,
        "name": canvas.name,
        "viewport": {"x": canvas.viewport_x, "y": canvas.viewport_y, "zoom": canvas.zoom},
        "nodes": [_node_response(n) for n in nodes],
        "created_at": canvas.created_at,
        "updated_at": canvas.updated_at,
    }


def _get_canvas(
    db: Session, workspace_id: UUID, project_id: UUID, canvas_id: UUID, *, lock: bool = False
) -> Canvas:
    statement = select(Canvas).where(
        Canvas.id == canvas_id,
        Canvas.workspace_id == workspace_id,
        Canvas.project_id == project_id,
    )
    if lock:
        statement = statement.with_for_update()
    canvas = db.scalar(statement)
    if canvas is None:
        raise HTTPException(status_code=404, detail="Canvas not found")
    return canvas


def _get_node(db: Session, canvas_id: UUID, node_id: str, *, lock: bool = False) -> CanvasNode:
    statement = select(CanvasNode).where(
        CanvasNode.id == node_id,
        CanvasNode.canvas_id == canvas_id,
    )
    if lock:
        statement = statement.with_for_update()
    node = db.scalar(statement)
    if node is None:
        raise HTTPException(status_code=404, detail="Canvas node not found")
    return node


# ------------------------------ canvases ------------------------------


def list_canvases(
    db: Session, workspace_id: UUID, project_id: UUID, user_id: UUID
) -> list[dict[str, object]]:
    _context(db, workspace_id, project_id, user_id, lock=False)
    canvases = db.scalars(
        select(Canvas)
        .where(Canvas.workspace_id == workspace_id, Canvas.project_id == project_id)
        .order_by(Canvas.updated_at.desc(), Canvas.created_at.desc(), Canvas.id)
    ).all()
    return [_canvas_response(db, c) for c in canvases]


def get_canvas(
    db: Session, workspace_id: UUID, project_id: UUID, canvas_id: UUID, user_id: UUID
) -> dict[str, object]:
    _context(db, workspace_id, project_id, user_id, lock=False)
    canvas = _get_canvas(db, workspace_id, project_id, canvas_id)
    return _canvas_response(db, canvas)


def create_canvas(
    db: Session, workspace_id: UUID, project_id: UUID, user_id: UUID, name: str
) -> dict[str, object]:
    _project, access = _context(db, workspace_id, project_id, user_id, lock=True)
    _require_collaborator(access)
    canvas = Canvas(
        workspace_id=workspace_id,
        project_id=project_id,
        created_by=user_id,
        name=name.strip() or "Untitled canvas",
    )
    db.add(canvas)
    db.flush()
    record_project_activity(
        db,
        workspace_id,
        project_id,
        user_id,
        "canvas.created",
        "canvas",
        canvas.id,
        {"name": canvas.name},
    )
    db.commit()
    db.refresh(canvas)
    return _canvas_response(db, canvas)


def update_canvas(
    db: Session,
    workspace_id: UUID,
    project_id: UUID,
    canvas_id: UUID,
    user_id: UUID,
    changes: dict[str, object],
) -> dict[str, object]:
    _project, access = _context(db, workspace_id, project_id, user_id, lock=True)
    _require_collaborator(access)
    canvas = _get_canvas(db, workspace_id, project_id, canvas_id, lock=True)
    if "name" in changes and changes["name"] is not None:
        canvas.name = str(changes["name"]).strip() or canvas.name
    viewport = changes.get("viewport")
    if isinstance(viewport, dict):
        canvas.viewport_x = float(viewport["x"])
        canvas.viewport_y = float(viewport["y"])
        canvas.zoom = float(viewport["zoom"])
    db.flush()
    record_project_activity(
        db, workspace_id, project_id, user_id, "canvas.updated", "canvas", canvas.id, {}
    )
    db.commit()
    db.refresh(canvas)
    return _canvas_response(db, canvas)


def delete_canvas(
    db: Session, workspace_id: UUID, project_id: UUID, canvas_id: UUID, user_id: UUID
) -> None:
    _project, access = _context(db, workspace_id, project_id, user_id, lock=True)
    canvas = _get_canvas(db, workspace_id, project_id, canvas_id, lock=True)
    # Canvas delete: the canvas author, or anyone who can manage the project.
    if not (access.can_manage_settings or canvas.created_by == user_id):
        raise HTTPException(status_code=403, detail="Canvas deletion denied")
    name = canvas.name
    record_project_activity(
        db, workspace_id, project_id, user_id, "canvas.deleted", "canvas", canvas.id, {"name": name}
    )
    db.delete(canvas)  # canvas_nodes cascade via FK ON DELETE CASCADE
    db.commit()


# ----------------------------- canvas nodes ----------------------------


def create_node(
    db: Session,
    workspace_id: UUID,
    project_id: UUID,
    canvas_id: UUID,
    user_id: UUID,
    values: dict[str, object],
) -> dict[str, object]:
    _project, access = _context(db, workspace_id, project_id, user_id, lock=True)
    _require_collaborator(access)
    canvas = _get_canvas(db, workspace_id, project_id, canvas_id, lock=True)
    node_type = str(values.get("type", "note"))
    if node_type not in CANVAS_NODE_TYPES:
        raise HTTPException(status_code=422, detail="Unsupported canvas node type")
    raw_data = values.get("data")
    node = CanvasNode(
        id=str(values.get("id") or uuid4()),
        canvas_id=canvas.id,
        workspace_id=workspace_id,
        project_id=project_id,
        type=node_type,
        x=float(values.get("x", 0.0) or 0.0),
        y=float(values.get("y", 0.0) or 0.0),
        width=float(values.get("width", 200.0) or 200.0),
        height=float(values.get("height", 160.0) or 160.0),
        rotation=float(values.get("rotation", 0.0) or 0.0),
        z_index=int(values.get("z_index", 0) or 0),
        locked=bool(values.get("locked", False)),
        visible=bool(values.get("visible", True)),
        data=dict(raw_data) if isinstance(raw_data, dict) else {},
        text=str(values.get("text", "")),
        color=str(values.get("color", "yellow")),
    )
    db.add(node)
    db.flush()
    db.commit()
    db.refresh(node)
    return _node_response(node)


def update_node(
    db: Session,
    workspace_id: UUID,
    project_id: UUID,
    canvas_id: UUID,
    node_id: str,
    user_id: UUID,
    changes: dict[str, object],
) -> dict[str, object]:
    _project, access = _context(db, workspace_id, project_id, user_id, lock=True)
    _require_collaborator(access)
    _get_canvas(db, workspace_id, project_id, canvas_id, lock=True)
    node = _get_node(db, canvas_id, node_id, lock=True)
    for field in ("x", "y", "width", "height", "rotation"):
        if field in changes and changes[field] is not None:
            setattr(node, field, float(changes[field]))
    if "z_index" in changes and changes["z_index"] is not None:
        node.z_index = int(changes["z_index"])
    if "locked" in changes and changes["locked"] is not None:
        node.locked = bool(changes["locked"])
    if "visible" in changes and changes["visible"] is not None:
        node.visible = bool(changes["visible"])
    if "data" in changes and changes["data"] is not None:
        raw_data = changes["data"]
        node.data = dict(raw_data) if isinstance(raw_data, dict) else {}
    if "text" in changes and changes["text"] is not None:
        node.text = str(changes["text"])
    if "color" in changes and changes["color"] is not None:
        node.color = str(changes["color"])
    db.flush()
    db.commit()
    db.refresh(node)
    return _node_response(node)


def delete_node(
    db: Session, workspace_id: UUID, project_id: UUID, canvas_id: UUID, node_id: str, user_id: UUID
) -> None:
    _project, access = _context(db, workspace_id, project_id, user_id, lock=True)
    _require_collaborator(access)
    _get_canvas(db, workspace_id, project_id, canvas_id, lock=True)
    node = _get_node(db, canvas_id, node_id, lock=True)
    db.delete(node)
    db.commit()
