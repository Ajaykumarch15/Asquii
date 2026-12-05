import psycopg2

db_url = 'postgresql://postgres.yovvhkzqlzhfkjwpumxz:Asquii%406411@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres'

conn = psycopg2.connect(db_url)
conn.autocommit = True
cur = conn.cursor()

# Check RLS status and policies for each table
tables = ['task_assignees', 'canvases', 'canvas_nodes']

for table in tables:
    print(f"\n=== {table} ===")
    
    # Check RLS status
    cur.execute(f"SELECT relname, relrowsecurity FROM pg_class WHERE relname = %s", (table,))
    result = cur.fetchone()
    if result:
        print(f"  RLS enabled: {result[1]}")
    
    # Check policies
    cur.execute("SELECT polname, polcmd, polroles, polqual, polwithcheck FROM pg_policy WHERE polrelid = %s::regclass", (table,))
    policies = cur.fetchall()
    if policies:
        for p in policies:
            print(f"  Policy: {p[0]}, cmd: {p[1]}, roles: {p[2]}, qual: {p[3]}, withcheck: {p[4]}")
    else:
        print("  No policies found")
    
    # Check if asquii_app can see the table
    cur.execute(f"SET LOCAL search_path TO public, pg_catalog; GRANT SELECT ON {table} TO asquii_app")
    
    # Try a simple select
    try:
        cur.execute(f"SELECT count(*) FROM {table}")
        count = cur.fetchone()[0]
        print(f"  Row count: {count}")
    except Exception as e:
        print(f"  Select error: {e}")

# Also check the task_assignees specifically for the assignee relationships
cur.execute("""
SELECT atttypid::regtype, attname 
FROM pg_attribute 
WHERE attrelid = 'task_assignees'::regclass 
AND attnum > 0 
ORDER BY attnum
""")
print("\ntask_assignees columns:")
for row in cur.fetchall():
    print(f"  {row}")

cur.close()
conn.close()
