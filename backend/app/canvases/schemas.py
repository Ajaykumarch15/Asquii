"""Canvas and canvas-node request/response schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

CanvasNodeType = Literal[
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
]
NOTE_COLORS = ("yellow", "pink", "blue", "green", "purple", "gray")

MIN_ZOOM = 0.1
MAX_ZOOM = 4.0

# Cap free-form node data so a single request cannot balloon.
MAX_NODE_DATA_BYTES = 200_000


def _clean_name(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("Name must not be blank")
    return value


def _validate_node_data(value: dict[str, Any]) -> dict[str, Any]:
    import json

    if len(json.dumps(value, separators=(",", ":"), default=str)) > MAX_NODE_DATA_BYTES:
        raise ValueError("Node data payload is too large")
    return value


class CanvasViewport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: float = 0.0
    y: float = 0.0
    zoom: float = Field(default=1.0, ge=MIN_ZOOM, le=MAX_ZOOM)


class CanvasCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(default="Untitled canvas", min_length=1, max_length=240)

    @model_validator(mode="after")
    def clean(self) -> CanvasCreate:
        self.name = _clean_name(self.name)
        return self


class CanvasUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=240)
    viewport: CanvasViewport | None = None

    @model_validator(mode="after")
    def validate_patch(self) -> CanvasUpdate:
        if not self.model_fields_set:
            raise ValueError("At least one supported field is required")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Name may not be null")
        if self.name is not None:
            self.name = _clean_name(self.name)
        return self


class CanvasNodeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str | None = Field(default=None, max_length=64)
    type: CanvasNodeType = "note"
    x: float = 0.0
    y: float = 0.0
    width: float = Field(default=200.0, gt=0)
    height: float = Field(default=160.0, gt=0)
    rotation: float = 0.0
    z_index: int = 0
    locked: bool = False
    visible: bool = True
    data: dict[str, Any] = Field(default_factory=dict)
    text: str = Field(default="", max_length=100_000)
    color: str = Field(default="yellow", max_length=32)

    @model_validator(mode="after")
    def validate_data(self) -> CanvasNodeCreate:
        _validate_node_data(self.data)
        return self


class CanvasNodeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: float | None = None
    y: float | None = None
    width: float | None = Field(default=None, gt=0)
    height: float | None = Field(default=None, gt=0)
    rotation: float | None = None
    z_index: int | None = None
    locked: bool | None = None
    visible: bool | None = None
    data: dict[str, Any] | None = None
    text: str | None = Field(default=None, max_length=100_000)
    color: str | None = Field(default=None, max_length=32)

    @model_validator(mode="after")
    def validate_patch(self) -> CanvasNodeUpdate:
        if not self.model_fields_set:
            raise ValueError("At least one supported field is required")
        for field in self.model_fields_set:
            if getattr(self, field) is None:
                raise ValueError("Null is not allowed for canvas node fields")
        if self.data is not None:
            _validate_node_data(self.data)
        return self


class CanvasNodeResponse(BaseModel):
    id: str
    canvas_id: UUID
    workspace_id: UUID
    project_id: UUID
    type: CanvasNodeType
    x: float
    y: float
    width: float
    height: float
    rotation: float
    z_index: int
    locked: bool
    visible: bool
    data: dict[str, Any]
    text: str
    color: str
    created_at: datetime
    updated_at: datetime


class CanvasResponse(BaseModel):
    id: UUID
    workspace_id: UUID
    project_id: UUID
    created_by: UUID
    name: str
    viewport: CanvasViewport
    nodes: list[CanvasNodeResponse] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
