"""Project infinite-canvas and canvas-node models."""

from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Float,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base
from app.models.mixins import TimestampMixin

CANVAS_NODE_TYPES = (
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

_NODE_TYPE_CHECK = (
    "type IN (" + ", ".join(f"'{node_type}'" for node_type in CANVAS_NODE_TYPES) + ")"
)


class Canvas(TimestampMixin, Base):
    """An infinite canvas owned by a project; holds pan/zoom viewport state."""

    __tablename__ = "canvases"
    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "workspace_id"],
            ["projects.id", "projects.workspace_id"],
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(["created_by"], ["profiles.user_id"], ondelete="RESTRICT"),
        CheckConstraint("zoom >= 0.1 AND zoom <= 4.0", name="zoom_range"),
        UniqueConstraint("id", "workspace_id", "project_id", name="uq_canvases_id_tenant"),
        Index("ix_canvases_project", "project_id"),
        Index("ix_canvases_workspace_project", "workspace_id", "project_id"),
    )

    id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    workspace_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_by: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(String(240), nullable=False)
    viewport_x: Mapped[float] = mapped_column(Float, nullable=False, server_default="0")
    viewport_y: Mapped[float] = mapped_column(Float, nullable=False, server_default="0")
    zoom: Mapped[float] = mapped_column(Float, nullable=False, server_default="1")


class CanvasNode(TimestampMixin, Base):
    """A node placed on a canvas in world coordinates."""

    __tablename__ = "canvas_nodes"
    __table_args__ = (
        ForeignKeyConstraint(
            ["canvas_id", "workspace_id", "project_id"],
            ["canvases.id", "canvases.workspace_id", "canvases.project_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(_NODE_TYPE_CHECK, name="type_allowed"),
        CheckConstraint("width > 0 AND height > 0", name="size_positive"),
        Index("ix_canvas_nodes_canvas", "canvas_id"),
        Index("ix_canvas_nodes_tenant", "workspace_id", "project_id"),
        Index("ix_canvas_nodes_z", "canvas_id", "z_index"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    canvas_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    workspace_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    type: Mapped[str] = mapped_column(String(32), nullable=False, server_default="note")
    x: Mapped[float] = mapped_column(Float, nullable=False, server_default="0")
    y: Mapped[float] = mapped_column(Float, nullable=False, server_default="0")
    width: Mapped[float] = mapped_column(Float, nullable=False, server_default="200")
    height: Mapped[float] = mapped_column(Float, nullable=False, server_default="160")
    rotation: Mapped[float] = mapped_column(Float, nullable=False, server_default="0")
    z_index: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    locked: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    visible: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")
    data: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    text: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    color: Mapped[str] = mapped_column(String(32), nullable=False, server_default="yellow")
