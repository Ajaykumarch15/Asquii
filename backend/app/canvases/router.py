"""Authenticated project canvas and canvas-node endpoints."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.jwt import CurrentUser
from app.canvases import service
from app.canvases.schemas import (
    CanvasCreate,
    CanvasNodeCreate,
    CanvasNodeResponse,
    CanvasNodeUpdate,
    CanvasResponse,
    CanvasUpdate,
)
from app.database.session import get_db

router = APIRouter(
    prefix="/workspaces/{workspace_id}/projects/{project_id}/canvases",
    tags=["canvases"],
)
UserDep = Annotated[CurrentUser, Depends(get_current_user)]
DBDep = Annotated[Session, Depends(get_db)]


# ------------------------------ canvases ------------------------------


@router.post("", response_model=CanvasResponse, status_code=status.HTTP_201_CREATED)
def create_canvas(
    workspace_id: UUID, project_id: UUID, body: CanvasCreate, user: UserDep, db: DBDep
) -> CanvasResponse:
    return CanvasResponse(
        **service.create_canvas(db, workspace_id, project_id, user.user_id, body.name)
    )


@router.get("", response_model=list[CanvasResponse])
def list_canvases(
    workspace_id: UUID, project_id: UUID, user: UserDep, db: DBDep
) -> list[CanvasResponse]:
    return [
        CanvasResponse(**row)
        for row in service.list_canvases(db, workspace_id, project_id, user.user_id)
    ]


@router.get("/{canvas_id}", response_model=CanvasResponse)
def get_canvas(
    workspace_id: UUID, project_id: UUID, canvas_id: UUID, user: UserDep, db: DBDep
) -> CanvasResponse:
    return CanvasResponse(
        **service.get_canvas(db, workspace_id, project_id, canvas_id, user.user_id)
    )


@router.patch("/{canvas_id}", response_model=CanvasResponse)
def update_canvas(
    workspace_id: UUID,
    project_id: UUID,
    canvas_id: UUID,
    body: CanvasUpdate,
    user: UserDep,
    db: DBDep,
) -> CanvasResponse:
    changes = body.model_dump(exclude_unset=True)
    return CanvasResponse(
        **service.update_canvas(db, workspace_id, project_id, canvas_id, user.user_id, changes)
    )


@router.delete("/{canvas_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_canvas(
    workspace_id: UUID, project_id: UUID, canvas_id: UUID, user: UserDep, db: DBDep
) -> Response:
    service.delete_canvas(db, workspace_id, project_id, canvas_id, user.user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ----------------------------- canvas nodes ----------------------------


@router.post(
    "/{canvas_id}/nodes", response_model=CanvasNodeResponse, status_code=status.HTTP_201_CREATED
)
def create_node(
    workspace_id: UUID,
    project_id: UUID,
    canvas_id: UUID,
    body: CanvasNodeCreate,
    user: UserDep,
    db: DBDep,
) -> CanvasNodeResponse:
    return CanvasNodeResponse(
        **service.create_node(
            db, workspace_id, project_id, canvas_id, user.user_id, body.model_dump()
        )
    )


@router.patch("/{canvas_id}/nodes/{node_id}", response_model=CanvasNodeResponse)
def update_node(
    workspace_id: UUID,
    project_id: UUID,
    canvas_id: UUID,
    node_id: str,
    body: CanvasNodeUpdate,
    user: UserDep,
    db: DBDep,
) -> CanvasNodeResponse:
    return CanvasNodeResponse(
        **service.update_node(
            db,
            workspace_id,
            project_id,
            canvas_id,
            node_id,
            user.user_id,
            body.model_dump(exclude_unset=True),
        )
    )


@router.delete("/{canvas_id}/nodes/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_node(
    workspace_id: UUID, project_id: UUID, canvas_id: UUID, node_id: str, user: UserDep, db: DBDep
) -> Response:
    service.delete_node(db, workspace_id, project_id, canvas_id, node_id, user.user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
