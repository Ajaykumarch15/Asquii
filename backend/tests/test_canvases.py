"""Static checks for the canvas schema, validation, migration, and RLS."""

from pathlib import Path

import pytest
from app.canvases.schemas import (
    CanvasCreate,
    CanvasNodeCreate,
    CanvasNodeUpdate,
    CanvasUpdate,
    CanvasViewport,
)
from app.models import Canvas, CanvasNode
from pydantic import ValidationError

MIGRATION = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0007_canvases.py"
MIGRATION_0008 = (
    Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0008_canvas_node_geometry.py"
)


# ------------------------------- schemas -------------------------------


def test_canvas_create_trims_name_and_defaults():
    assert CanvasCreate(name="  Board  ").name == "Board"
    assert CanvasCreate().name == "Untitled canvas"


def test_canvas_create_rejects_blank_and_unknown():
    with pytest.raises(ValidationError):
        CanvasCreate(name="   ")
    with pytest.raises(ValidationError):
        CanvasCreate(name="x", project_id="nope")  # type: ignore[call-arg]


def test_canvas_update_requires_at_least_one_field():
    with pytest.raises(ValidationError):
        CanvasUpdate()
    with pytest.raises(ValidationError):
        CanvasUpdate(name=None)
    with pytest.raises(ValidationError):
        CanvasUpdate(name="ok", extra="nope")  # type: ignore[call-arg]


def test_canvas_viewport_zoom_bounds():
    assert CanvasViewport(zoom=0.1).zoom == 0.1
    assert CanvasViewport(zoom=4.0).zoom == 4.0
    with pytest.raises(ValidationError):
        CanvasViewport(zoom=0.05)
    with pytest.raises(ValidationError):
        CanvasViewport(zoom=5.0)


def test_canvas_node_create_defaults_and_optional_id():
    node = CanvasNodeCreate()
    assert node.type == "note"
    assert node.width == 200.0 and node.height == 160.0
    assert CanvasNodeCreate(id="note-123").id == "note-123"
    with pytest.raises(ValidationError):
        CanvasNodeCreate(width=0)
    with pytest.raises(ValidationError):
        CanvasNodeCreate(type="rect")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CanvasNodeCreate(bogus=1)  # type: ignore[call-arg]


def test_canvas_node_update_requires_field_and_rejects_null():
    with pytest.raises(ValidationError):
        CanvasNodeUpdate()
    with pytest.raises(ValidationError):
        CanvasNodeUpdate(text=None)
    with pytest.raises(ValidationError):
        CanvasNodeUpdate(width=-1)
    patch = CanvasNodeUpdate(text="hi", x=3.0)
    assert patch.model_dump(exclude_unset=True) == {"text": "hi", "x": 3.0}


# -------------------------- rich node types ----------------------------

SUPPORTED_NODE_TYPES = (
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
)


def test_canvas_node_create_accepts_all_supported_types():
    for node_type in SUPPORTED_NODE_TYPES:
        node = CanvasNodeCreate(type=node_type)  # type: ignore[arg-type]
        assert node.type == node_type
    with pytest.raises(ValidationError):
        CanvasNodeCreate(type="star")  # type: ignore[arg-type]


def test_canvas_node_geometry_defaults():
    node = CanvasNodeCreate()
    assert node.rotation == 0.0
    assert node.z_index == 0
    assert node.locked is False
    assert node.visible is True
    assert node.data == {}


def test_canvas_node_update_accepts_geometry_fields():
    patch = CanvasNodeUpdate(
        rotation=1.5, z_index=3, locked=True, visible=False, data={"src": "x.png"}
    )
    dumped = patch.model_dump(exclude_unset=True)
    assert dumped == {
        "rotation": 1.5,
        "z_index": 3,
        "locked": True,
        "visible": False,
        "data": {"src": "x.png"},
    }
    with pytest.raises(ValidationError):
        CanvasNodeUpdate(data=None)


def test_canvas_node_data_size_guard():
    with pytest.raises(ValidationError):
        CanvasNodeCreate(data={"blob": "x" * 250_000})


# ------------------------------- models --------------------------------


def test_canvas_tables_registered_and_constraints():
    assert Canvas.__tablename__ == "canvases"
    assert CanvasNode.__tablename__ == "canvas_nodes"
    canvas_tables = Canvas.__table__
    assert any(c.name == "uq_canvases_id_tenant" for c in canvas_tables.constraints)
    assert any("zoom" in (c.name or "") for c in canvas_tables.constraints)
    node_fks = {
        tuple(el.target_fullname for el in fk.constraint.elements)
        for fk in CanvasNode.__table__.foreign_keys
    }
    assert any(
        t == ("canvases.id", "canvases.workspace_id", "canvases.project_id") for t in node_fks
    )
    cascade = [fk.constraint for fk in CanvasNode.__table__.foreign_keys]
    assert any(fk.ondelete == "CASCADE" for fk in cascade)


def test_canvas_node_geometry_columns():
    columns = CanvasNode.__table__.columns
    for name in ("rotation", "z_index", "locked", "visible", "data"):
        assert name in columns
    assert columns["rotation"].nullable is False
    assert columns["z_index"].nullable is False
    assert columns["locked"].nullable is False
    assert columns["visible"].nullable is False
    assert columns["data"].nullable is False


# ----------------------------- migration 0007 --------------------------


def test_migration_0007_chain_and_ops():
    source = MIGRATION.read_text(encoding="utf-8")
    assert 'revision: str = "0007_canvases"' in source
    assert 'down_revision: str | None = "0006_task_multi_assignees"' in source
    assert source.count("CREATE TABLE canvases") == 1
    assert source.count("CREATE TABLE canvas_nodes") == 1
    assert "ON DELETE CASCADE" in source
    assert "ON DELETE RESTRICT" in source
    assert "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.canvases TO asquii_app" in source
    assert (
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.canvas_nodes TO asquii_app" in source
    )
    assert "ENABLE ROW LEVEL SECURITY" in source
    assert "DROP TABLE canvases" in source and "DROP TABLE canvas_nodes" in source


def test_migration_0007_rls_policies():
    source = MIGRATION.read_text(encoding="utf-8")
    for policy in (
        "asquii_canvases_select",
        "asquii_canvases_insert",
        "asquii_canvases_update",
        "asquii_canvases_delete",
        "asquii_canvas_nodes_select",
        "asquii_canvas_nodes_insert",
        "asquii_canvas_nodes_update",
        "asquii_canvas_nodes_delete",
    ):
        assert policy in source
    assert "private.can_read_project(workspace_id, project_id)" in source
    assert "private.can_collaborate(workspace_id, project_id)" in source
    assert "private.can_manage_project(workspace_id, project_id)" in source
    assert "private.current_actor()" in source
    assert "created_by = private.current_actor()" in source
    # node type restricted to note; sizes positive; zoom range
    assert "CHECK (type IN ('note'))" in source
    assert "CHECK (width > 0 AND height > 0)" in source
    assert "CHECK (zoom >= 0.1 AND zoom <= 4.0)" in source


# ----------------------------- migration 0008 --------------------------


def test_migration_0008_chain_and_ops():
    source = MIGRATION_0008.read_text(encoding="utf-8")
    assert 'revision: str = "0008_canvas_node_geometry"' in source
    assert 'down_revision: str | None = "0007_canvases"' in source
    for column in ("rotation", "z_index", "locked", "visible", "data"):
        assert f"ADD COLUMN {column}" in source
    assert "DROP CONSTRAINT canvas_nodes_type_allowed" in source
    assert "ix_canvas_nodes_z" in source
    # All supported node types are permitted by the generated relaxed CHECK.
    namespace: dict[str, object] = {}
    exec(compile(source, str(MIGRATION_0008), "exec"), namespace)
    types_sql = namespace["_TYPES_SQL"]
    assert isinstance(types_sql, str)
    for node_type in SUPPORTED_NODE_TYPES:
        assert f"'{node_type}'" in types_sql


def test_migration_0008_downgrade_restores_note_only():
    source = MIGRATION_0008.read_text(encoding="utf-8")
    downgrade = source.split("def downgrade()", 1)[1]
    assert "CHECK (type IN ('note'))" in downgrade
    for column in ("rotation", "z_index", "locked", "visible", "data"):
        assert f"DROP COLUMN IF EXISTS {column}" in downgrade
