import psycopg2

db_url = 'postgresql://postgres.yovvhkzqlzhfkjwpumxz:Asquii%406411@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres'

conn = psycopg2.connect(db_url)
conn.autocommit = True
cur = conn.cursor()

# Check what tables exist
cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name")
tables = [row[0] for row in cur.fetchall()]
print("Tables in public schema:", tables)

# Check for specific tables
for table in ['task_assignees', 'canvases', 'canvas_nodes']:
    if table in tables:
        print(f"{table} EXISTS")
    else:
        print(f"{table} MISSING")

cur.close()
conn.close()
