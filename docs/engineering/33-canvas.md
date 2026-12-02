# Infinite Canvas

**Status:** Phase 1 (frontend MVP) + Phase 2 (backend persistence, rich node types) + Phase 3 (advanced editor UX: grouping, align/distribute, snapping/guides, rotation handle, minimap, PNG/JSON export) implemented. Project-level feature.

This document describes the infinite canvas feature added in Phase 1, backed by real per-project persistence in Phase 2, and extended with advanced editing/export in Phase 3. It is **not** tied to any pre-existing canvas plan (none existed in the repo).

## Where it lives

- **Project tab:** "Canvas" inside a project (not workspace).
  - Signed-in: `frontend/src/components/RealProjectDetailPage.tsx` → `canvas` tab → `RealCanvasPage`.
  - Anonymous demo: `frontend/src/App.tsx` `ProjectRoute` → `CanvasPage`.
- **Sidebar:** project nav item `Canvas` (`frontend/src/components/Sidebar.tsx`, `prototypeProjectNav` + `realProjectNav`); command palette "Go to canvas".

## Frontend

Module `frontend/src/modules/canvas/`:

- `model.ts` — `Canvas`, `CanvasNode`, `CanvasViewport`; `CANVAS_NODE_TYPES`, `NODE_TYPE_LABELS`, `NODE_DEFAULT_SIZE`, `createCanvas(name, projectId)`, `createNodeOfType(type, x, y)`, `createNote`, `clampZoom`, `MIN_ZOOM=0.1`, `MAX_ZOOM=4`, `NOTE_COLORS`; `localStorage` persistence (`asquii.canvases.v1`) for anonymous mode; `createId`. Node type + geometry/behaviour fields (`type`, `rotation`, `z_index`, `locked`, `visible`, `data`) hydrate with safe defaults for older stored canvases.
- `InfiniteCanvas.tsx` — infinite surface. **Pan** drag background; **wheel zoom toward cursor** (native non-passive listener; `exp(-deltaY*k)`, clamped); zoom in/out/reset; infinite dotted grid synced to pan/zoom; world transform `translate(x,y) scale(zoom)`. **Drawing palette** (`select` + `note/text/rectangle/circle/diamond/triangle/line/frame/image`, also keyboard `V,N,T,R,O,D,G,L,F,I`; `Esc` cancels): click empty canvas to drop a centred node of the active type. **Nodes**: drag, 8-handle resize, inline edit, select/multi-select/marquee (`Shift`+drag), copy/cut/paste/duplicate, undo/redo, delete (`Del`/`Backspace`), lock, hide/show, bring-to-front/send-to-back, recolor, image URL. `role="application"`.
  - **Connectors** are `connector` nodes with `data.from`/`data.to`; created via **Connect** when exactly two nodes are selected and drawn as an SVG arrow anchored to the nodes' edges (not drag-to-connect yet). They are excluded from box rendering and selected by clicking the arrow.
  - **Frames** render as labelled containers; **images** render a URL placeholder until `data.src` is set; **lines** render a stroke; shapes use an inline stretched SVG with an overlaid textarea.
  - **Phase 3 — advanced editing:** *grouping* via a shared `data.groupId` (group/ungroup buttons + `Ctrl+G` / `Ctrl+Shift+G`; clicking a member selects the whole group and a dashed outline is drawn around selected groups — no migration needed); *align* (left/centre/right/top/middle/bottom) and *distribute* (H/V, ≥3 nodes) acting only on movable, non-connector nodes; *snapping* to other nodes' edges/centres with a background-grid fallback, Alt-held bypass, a Magnet toolbar toggle and pink **smart-guide** overlays; a **rotation handle** above a single selected node (drag around the centre, Shift = 15° steps, one history entry per gesture, degrees); a **minimap** overlay (content + viewport bounding box, click to re-centre, `Map` toolbar toggle, sized from a `ResizeObserver`); and **Export PNG / Export JSON** toolbar buttons with a transient status notice.
- `exporter.ts` — dependency-free export: `downloadCanvasJson(canvas)` (pretty-printed `asquii-canvas-v1` document) and `async downloadCanvasPng(canvas)` (manually paints connectors then nodes in z-order onto an offscreen 2D canvas at 2× — capped — resolution, with per-node rotation, text wrapping, shape paths, cover-cropped images and arrowheads; CORS/missing images degrade to placeholders; blob → download).
- `CanvasPage.tsx` — **anonymous/local mode** (`projectId`, `localStorage`), canvas create/rename/delete + per-project filter; exports `DeleteConfirm`.
- `RealCanvasPage.tsx` — **signed-in/backend mode** (`workspaceId`, `projectId`, `getAccessToken`).
- `canvas.css`.

### Canvas creation
Name + **Create canvas** → creates a canvas **in the current project** (anonymous: `localStorage`; signed-in: `POST …/canvases`), opens it immediately. **Multiple canvases per project**; independent names/notes/viewport; unique ids; no name-uniqueness requirement.

### Canvas delete
Per-canvas trash + **Delete canvas** → confirmation dialog ("permanently removes… can't be undone") → removes canvas + all its nodes. Signed-in: server `DELETE`. Anonymous: filter from `localStorage`. Deleting one canvas leaves others intact.

### Per-project
Signed-in `projectId` = real project UUID; anonymous `projectId` = prototype id. Canvases are filtered by project; creation sets current project. (Local mode shares one `localStorage` array filtered by `projectId`; backend mode is per-project in Postgres.)

## Backend (Phase 2)

Module `backend/app/canvases/`, router under `/api/v1`.

### Endpoints (`/workspaces/{workspace_id}/projects/{project_id}/canvases`)
Authenticated (`get_current_user`), project membership + tenant scoping, archived→**409** read-only.
- `POST ""` `{name}` → create (`can_collaborate`, `created_by=self`) → `201 CanvasResponse`
- `GET ""` list project canvases (newest first)
- `GET /{canvas_id}`
- `PATCH /{canvas_id}` `{name?, viewport?{x,y,zoom}}`
- `DELETE /{canvas_id}` → `204`. **Canvas delete**: `can_manage_settings` (Owner/Admin/PM) **or** canvas author. Nodes cascade.
- `POST /{canvas_id}/nodes` `{id?,type,x,y,width,height,rotation?,z_index?,locked?,visible?,data?,text,color}` → `201`
- `PATCH /{canvas_id}/nodes/{node_id}` mutable subset (`x,y,width,height,rotation,z_index,locked,visible,data,text,color`; `type` immutable) → node
- `DELETE /{canvas_id}/nodes/{node_id}` → `204`

Activity recorded: `canvas.created`, `canvas.updated`, `canvas.deleted` (`record_project_activity`).

### Data model
**`canvases`**: `id uuid pk`, `workspace_id`, `project_id`, `created_by`, `name`, `viewport_x`, `viewport_y`, `zoom` (CHECK `0.1..4.0`), `created_at`, `updated_at`; FK `(project_id,workspace_id)→projects(id,workspace_id)` RESTRICT; FK `created_by→profiles.user_id`; unique `(id,workspace_id,project_id)`.
**`canvas_nodes`**: `id varchar(64) pk` (client id allowed; server uuid fallback), `canvas_id`, `workspace_id`, `project_id`, `type` CHECK (`note,text,rectangle,circle,diamond,triangle,line,connector,image,frame`), `x`,`y`,`width`,`height` CHECK `width>0 AND height>0`, `rotation`, `z_index`, `locked`, `visible`, `data jsonb` (≤200 KB enforced by Pydantic), `text`, `color`, timestamps; FK `(canvas_id,workspace_id,project_id)→canvases(...)` **ON DELETE CASCADE**; index `(canvas_id, z_index)`.

### Migration
`backend/alembic/versions/0007_canvases.py`, revision `0007_canvases`, revises `0006_task_multi_assignees`. Creates tables/indexes, `gen_random_uuid`, `GRANT … TO asquii_app`, **RLS** (`ENABLE ROW LEVEL SECURITY`, `TO asquii_app`): read `private.can_read_project`, write `private.can_collaborate`, delete `created_by=private.current_actor() OR private.can_manage_project`; nodes inherit. Downgrade drops policies + tables. Runs as `postgres` owner. `db/roles/app_least_privilege.sql` updated. Apply with `alembic upgrade head` then `scripts/apply_app_role.py` on an empty/non-production DB.

`backend/alembic/versions/0008_canvas_node_geometry.py`, revision `0008_canvas_node_geometry`, revises `0007_canvases`. **Additive**: adds `rotation`, `z_index`, `locked`, `visible`, `data jsonb` (all `NOT NULL` with defaults so existing notes stay valid), relaxes the node `type` CHECK to the full primitive set, and adds `ix_canvas_nodes_z (canvas_id, z_index)`. Downgrade collapses non-note types to `note`, restores the note-only CHECK, and drops the columns. New columns inherit the table's existing grants/RLS. Requires the `postgres` owner role.
> **Not applied here:** no reachable Postgres in this environment; verify `alembic current`, RLS two-user isolation, and downgrade on a staging DB before production.

### Frontend API
`frontend/src/lib/api/canvas.ts` — `canvasApi`. Signed-in `RealCanvasPage` does **optimistic local + ~300 ms debounced remote sync**, diffing last-synced→latest (coalesces pan/drag); node diffing; `friendlyError` + retry. **Node id reconciliation:** frontend `note-<uuid>` (≤64) sent on create; persisted as-is.

## Frontend-only mode
Anonymous demo keeps canvas in `localStorage` (`asquii.canvases.v1`), no backend. Real projects use Postgres. No realtime/multi-user.

## Tests
- Backend: `backend/tests/test_canvases.py` (schema validation incl. all node types + data size guard, model constraints incl. geometry columns, migration `0007` chain/ops/RLS and `0008` chain/downgrade) + updated `test_models`/`test_migrations`. Full backend suite green; 15 DB-integration tests require a live Postgres.
- No frontend test runner configured; verified via `tsc -b && vite build` + browser checks (Phase 3: grouping/ungrouping, align + distribute, snapping + smart guides, rotation handle, minimap click-to-pan, PNG/JSON export downloads all exercised in the browser).

## Next phases (not implemented)
Connector UX beyond connect-selected (drag-to-connect, labels, rerouting); text/shape indent & rich text; image upload/storage (URL only today); frame auto-containment; realtime/multi-user + presence + comments; project-data integration (link tasks/resources); CRDT + version history + offline + virtualization; RLS/E2E + docs hardening. See conversation roadmap.

**Done in Phase 3:** align/distribute, grouping, grid/object snapping + smart guides, rotation handle, minimap, PNG/JSON export.
