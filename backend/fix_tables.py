import psycopg2

db_url = 'postgresql://postgres.yovvhkzqlzhfkjwpumxz:Asquii%406411@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres'

conn = psycopg2.connect(db_url)
conn.autocommit = True
cur = conn.cursor()

# Create task_assignees table (from migration 0006)
cur.execute("""
CREATE TABLE public.task_assignees (
    task_id uuid NOT NULL,
    user_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    CONSTRAINT pk_task_assignees PRIMARY KEY (task_id, user_id),
    CONSTRAINT fk_task_assignees_task_id_tasks
        FOREIGN KEY (task_id, workspace_id, project_id)
        REFERENCES tasks (id, workspace_id, project_id) ON DELETE CASCADE,
    CONSTRAINT fk_task_assignees_workspace_id_project_members
        FOREIGN KEY (workspace_id, project_id, user_id)
        REFERENCES project_members (workspace_id, project_id, user_id)
        ON DELETE RESTRICT
)
""")
print('task_assignees table created/verified')

# Create canvases table (from migration 0007)
cur.execute("""
CREATE TABLE public.canvases (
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
""")
print('canvases table created/verified')

# Create canvas_nodes table (from migration 0007)
cur.execute("""
CREATE TABLE public.canvas_nodes (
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
""")
print('canvas_nodes table created/verified')

# Create indexes for task_assignees (from migration 0006)
cur.execute("CREATE INDEX ix_task_assignees_user_id ON public.task_assignees (user_id)")
cur.execute("CREATE INDEX ix_task_assignees_workspace_project_user ON public.task_assignees (workspace_id, project_id, user_id)")
print('task_assignees indexes created/verified')

# Create indexes for canvases (from migration 0007)
cur.execute("CREATE INDEX ix_canvases_project ON public.canvases (project_id)")
cur.execute("CREATE INDEX ix_canvases_workspace_project ON public.canvases (workspace_id, project_id)")
print('canvases indexes created/verified')

# Grant permissions (from migration 0006 and 0007)
cur.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.task_assignees TO asquii_app")
cur.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.canvases TO asquii_app")
cur.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.canvas_nodes TO asquii_app")
print('Permissions granted to asquii_app')

# Enable RLS on tables (from migration 0006 and 0007)
cur.execute("ALTER TABLE public.task_assignees ENABLE ROW LEVEL SECURITY")
cur.execute("ALTER TABLE public.canvases ENABLE ROW LEVEL SECURITY")
cur.execute("ALTER TABLE public.canvas_nodes ENABLE ROW LEVEL SECURITY")
print('Row-level security enabled on tables')

# Create RLS policies for task_assignees (from migration 0006)
cur.execute("""CREATE POLICY asquii_task_assignees_select ON public.task_assignees
FOR SELECT TO asquii_app
USING (private.can_read_project(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_task_assignees_insert ON public.task_assignees
FOR INSERT TO asquii_app
WITH CHECK (private.can_collaborate(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_task_assignees_update ON public.task_assignees
FOR UPDATE TO asquii_app
USING (private.can_collaborate(workspace_id, project_id))
WITH CHECK (private.can_collaborate(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_task_assignees_delete ON public.task_assignees
FOR DELETE TO asquii_app
USING (private.can_collaborate(workspace_id, project_id))""")
print('RLS policies created on task_assignees')

# Create RLS policies for canvases (from migration 0007)
cur.execute("""CREATE POLICY asquii_canvases_select ON public.canvases
FOR SELECT TO asquii_app USING (private.can_read_project(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_canvases_insert ON public.canvases
FOR INSERT TO asquii_app
WITH CHECK (created_by = private.current_actor() AND private.can_collaborate(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_canvases_update ON public.canvases
FOR UPDATE TO asquii_app
USING (private.can_collaborate(workspace_id, project_id))
WITH CHECK (private.can_collaborate(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_canvases_delete ON public.canvases
FOR DELETE TO asquii_app
USING (created_by = private.current_actor() OR private.can_manage_project(workspace_id, project_id))""")
print('RLS policies created on canvases')

# Create RLS policies for canvas_nodes (from migration 0007)
cur.execute("""CREATE POLICY asquii_canvas_nodes_select ON public.canvas_nodes
FOR SELECT TO asquii_app USING (private.can_read_project(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_canvas_nodes_insert ON public.canvas_nodes
FOR INSERT TO asquii_app WITH CHECK (private.can_collaborate(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_canvas_nodes_update ON public.canvas_nodes
FOR UPDATE TO asquii_app
USING (private.can_collaborate(workspace_id, project_id))
WITH CHECK (private.can_collaborate(workspace_id, project_id))""")
cur.execute("""CREATE POLICY asquii_canvas_nodes_delete ON public.canvas_nodes
FOR DELETE TO asquii_app USING (private.can_collaborate(workspace_id, project_id))""")
print('RLS policies created on canvas_nodes')

cur.close()
conn.close()
print('\nAll tables and policies created successfully!')
