"""Add per-project infinite canvases and canvas nodes.

Revision ID: 0007_canvases
Revises: 0006_task_multi_assignees
Create Date: 2026-12-01

`canvases` is a project-owned infinite canvas (name + pan/zoom viewport).
`canvas_nodes` holds nodes in world coordinates; nodes cascade-delete with
their canvas. Row-level security mirrors `resources`: read for any active
workspace member on readable projects, writes require project collaboration,
and canvas deletion requires project management or being the canvas author.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0007_canvases"
down_revision: str | None = "0006_task_multi_assignees"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL search_path TO public, pg_catalog")
    op.execute(
        "DO $audit$\n"
        "BEGIN\n"
        "    IF current_user <> 'postgres' THEN\n"
        "        RAISE EXCEPTION 'Migration 0007 must run as the postgres table owner'\n"
        "            USING DETAIL = 'Current migration role: ' || current_user,\n"
        "                  HINT = 'Run alembic with DATABASE_MIGRATE_URL';\n"
        "END;\n"
        "$audit$;"
    )

    op.execute(
        """
        CREATE TABLE canvases (
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            workspace_id uuid NOT NULL,
            project_id uuid NOT NULL,
            created_by uuid NOT NULL,
            name varchar(240) NOT NULL,
            viewport_x double precision NOT NULL DEFAULT 0,
            viewport_y double precision NOT NULL DEFAULT 0,
            zoom double precision NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT pk_canvases PRIMARY KEY (id),
            CONSTRAINT uq_canvases_id_tenant UNIQUE (id, workspace_id, project_id),
            CONSTRAINT fk_canvases_project
                FOREIGN KEY (project_id, workspace_id)
                REFERENCES projects (id, workspace_id) ON DELETE RESTRICT,
            CONSTRAINT fk_canvases_created_by
                FOREIGN KEY (created_by) REFERENCES profiles (user_id) ON DELETE RESTRICT,
            CONSTRAINT canvases_zoom_range CHECK (zoom >= 0.1 AND zoom <= 4.0)
        )
        """
    )
    op.execute("CREATE INDEX ix_canvases_project ON canvases (project_id)")
    op.execute("CREATE INDEX ix_canvases_workspace_project ON canvases (workspace_id, project_id)")

    op.execute(
        """
        CREATE TABLE canvas_nodes (
            id varchar(64) NOT NULL,
            canvas_id uuid NOT NULL,
            workspace_id uuid NOT NULL,
            project_id uuid NOT NULL,
            type varchar(32) NOT NULL DEFAULT 'note',
            x double precision NOT NULL DEFAULT 0,
            y double precision NOT NULL DEFAULT 0,
            width double precision NOT NULL DEFAULT 200,
            height double precision NOT NULL DEFAULT 160,
            text text NOT NULL DEFAULT '',
            color varchar(32) NOT NULL DEFAULT 'yellow',
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT pk_canvas_nodes PRIMARY KEY (id),
            CONSTRAINT fk_canvas_nodes_canvas
                FOREIGN KEY (canvas_id, workspace_id, project_id)
                REFERENCES canvases (id, workspace_id, project_id) ON DELETE CASCADE,
            CONSTRAINT canvas_nodes_type_allowed CHECK (type IN ('note')),
            CONSTRAINT canvas_nodes_size_positive CHECK (width > 0 AND height > 0)
        )
        """
    )
    op.execute("CREATE INDEX ix_canvas_nodes_canvas ON canvas_nodes (canvas_id)")
    op.execute("CREATE INDEX ix_canvas_nodes_tenant ON canvas_nodes (workspace_id, project_id)")

    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.canvases TO asquii_app")
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.canvas_nodes TO asquii_app")

    # Row-level security ---------------------------------------------------
    op.execute("ALTER TABLE canvases ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY asquii_canvases_select ON public.canvases "
        "FOR SELECT TO asquii_app USING (private.can_read_project(workspace_id, project_id))"
    )
    op.execute(
        "CREATE POLICY asquii_canvases_insert ON public.canvases "
        "FOR INSERT TO asquii_app "
        "WITH CHECK (created_by = private.current_actor() AND private.can_collaborate(workspace_id, project_id))"
    )
    op.execute(
        "CREATE POLICY asquii_canvases_update ON public.canvases "
        "FOR UPDATE TO asquii_app "
        "USING (private.can_collaborate(workspace_id, project_id)) "
        "WITH CHECK (private.can_collaborate(workspace_id, project_id))"
    )
    op.execute(
        "CREATE POLICY asquii_canvases_delete ON public.canvases "
        "FOR DELETE TO asquii_app "
        "USING (created_by = private.current_actor() OR private.can_manage_project(workspace_id, project_id))"
    )

    op.execute("ALTER TABLE canvas_nodes ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY asquii_canvas_nodes_select ON public.canvas_nodes "
        "FOR SELECT TO asquii_app USING (private.can_read_project(workspace_id, project_id))"
    )
    op.execute(
        "CREATE POLICY asquii_canvas_nodes_insert ON public.canvas_nodes "
        "FOR INSERT TO asquii_app WITH CHECK (private.can_collaborate(workspace_id, project_id))"
    )
    op.execute(
        "CREATE POLICY asquii_canvas_nodes_update ON public.canvas_nodes "
        "FOR UPDATE TO asquii_app "
        "USING (private.can_collaborate(workspace_id, project_id)) "
        "WITH CHECK (private.can_collaborate(workspace_id, project_id))"
    )
    op.execute(
        "CREATE POLICY asquii_canvas_nodes_delete ON public.canvas_nodes "
        "FOR DELETE TO asquii_app USING (private.can_collaborate(workspace_id, project_id))"
    )


def downgrade() -> None:
    op.execute("SET LOCAL search_path TO public, pg_catalog")
    for policy in (
        "asquii_canvas_nodes_select",
        "asquii_canvas_nodes_insert",
        "asquii_canvas_nodes_update",
        "asquii_canvas_nodes_delete",
    ):
        op.execute(f"DROP POLICY IF EXISTS {policy} ON public.canvas_nodes")
    op.execute("ALTER TABLE canvas_nodes DISABLE ROW LEVEL SECURITY")
    op.execute("DROP TABLE canvas_nodes")
    for policy in (
        "asquii_canvases_select",
        "asquii_canvases_insert",
        "asquii_canvases_update",
        "asquii_canvases_delete",
    ):
        op.execute(f"DROP POLICY IF EXISTS {policy} ON public.canvases")
    op.execute("ALTER TABLE canvases DISABLE ROW LEVEL SECURITY")
    op.execute("DROP TABLE canvases")


