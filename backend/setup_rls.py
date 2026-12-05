import psycopg2

db_url = 'postgresql://postgres.yovvhkzqlzhfkjwpumxz:Asquii%406411@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres'

conn = psycopg2.connect(db_url)
conn.autocommit = True
cur = conn.cursor()

tables = ['task_assignees', 'canvases', 'canvas_nodes']

for table in tables:
    print(f"\n=== {table} ===")
    
    # Enable RLS
    cur.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    print(f"  RLS enabled")
    
    # Create RLS policies based on migration scripts
    if table == 'task_assignees':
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
        print(f"  RLS policies created for task_assignees")
    
    elif table == 'canvases':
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
        print(f"  RLS policies created for canvases")
    
    elif table == 'canvas_nodes':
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
        print(f"  RLS policies created for canvas_nodes")

# Also grant SELECT on the tables to asquii_app if not already done
for table in tables:
    try:
        cur.execute(f"GRANT SELECT ON public.{table} TO asquii_app")
        print(f"  Granted SELECT on {table} to asquii_app")
    except Exception as e:
        print(f"  Could not grant SELECT on {table}: {e}")

cur.close()
conn.close()
print("\nDone! RLS and policies are now set up.")
