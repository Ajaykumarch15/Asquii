"""Extend canvas nodes with geometry/behaviour columns and richer node types.

Revision ID: 0008_canvas_node_geometry
Revises: 0007_canvases
Create Date: 2026-12-01

Adds the geometry and behaviour fields the frontend already models
(`rotation`, `z_index`, `locked`, `visible`, `data`) and relaxes the
`type` CHECK from `note`-only to the full set of canvas primitives.

Additive and backfill-safe: every new column has a server default, so existing
`note` rows stay valid. RLS/grants are untouched — new columns inherit the
table's existing grants and policies.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0008_canvas_node_geometry"
down_revision: str | None = "0007_canvases"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NODE_TYPES = (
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

_TYPES_SQL = ", ".join(f"'{node_type}'" for node_type in _NODE_TYPES)


def upgrade() -> None:
    op.execute("SET LOCAL search_path TO public, pg_catalog")
    op.execute(
        "DO $audit$\n"
        "BEGIN\n"
        "    IF current_user <> 'postgres' THEN\n"
        "        RAISE EXCEPTION 'Migration 0008 must run as the postgres table owner'\n"
        "            USING DETAIL = 'Current migration role: ' || current_user,\n"
        "                  HINT = 'Run alembic with DATABASE_MIGRATE_URL';\n"
        "END;\n"
        "$audit$;"
    )

    # Additive geometry/behaviour columns; all defaults keep existing notes valid.
    op.execute(
        """
        ALTER TABLE canvas_nodes
            ADD COLUMN rotation double precision NOT NULL DEFAULT 0,
            ADD COLUMN z_index integer NOT NULL DEFAULT 0,
            ADD COLUMN locked boolean NOT NULL DEFAULT false,
            ADD COLUMN visible boolean NOT NULL DEFAULT true,
            ADD COLUMN data jsonb NOT NULL DEFAULT '{}'::jsonb
        """
    )

    # Relax the node-type allow-list to the full canvas primitive set.
    op.execute("ALTER TABLE canvas_nodes DROP CONSTRAINT canvas_nodes_type_allowed")
    op.execute(
        "ALTER TABLE canvas_nodes ADD CONSTRAINT canvas_nodes_type_allowed "
        f"CHECK (type IN ({_TYPES_SQL}))"
    )

    # Layering lookups scan per-canvas ordered by z.
    op.execute("CREATE INDEX ix_canvas_nodes_z ON canvas_nodes (canvas_id, z_index)")


def downgrade() -> None:
    op.execute("SET LOCAL search_path TO public, pg_catalog")
    op.execute("DROP INDEX IF EXISTS ix_canvas_nodes_z")

    # Collapse richer node types back to notes before re-imposing the old CHECK.
    # This is intentionally lossy: a downgrade discards the extra type geometry.
    op.execute("UPDATE canvas_nodes SET type = 'note' WHERE type <> 'note'")
    op.execute("ALTER TABLE canvas_nodes DROP CONSTRAINT canvas_nodes_type_allowed")
    op.execute(
        "ALTER TABLE canvas_nodes ADD CONSTRAINT canvas_nodes_type_allowed CHECK (type IN ('note'))"
    )

    op.execute(
        """
        ALTER TABLE canvas_nodes
            DROP COLUMN IF EXISTS data,
            DROP COLUMN IF EXISTS visible,
            DROP COLUMN IF EXISTS locked,
            DROP COLUMN IF EXISTS z_index,
            DROP COLUMN IF EXISTS rotation
        """
    )
