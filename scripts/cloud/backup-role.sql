-- Least-privilege role for the nightly backup. Run as the database owner, once, and again
-- after any release that adds a table to the plainhand schema (it is safe to repeat).
--
--   psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 -v backup_password='<long random password>' \
--     -f scripts/cloud/backup-role.sql
--
-- The role can log in, read the plainhand schema and nothing else, and its sessions are
-- read-only. Every plainhand table has row level security with no policies, so the role is
-- given one SELECT policy per table instead of the BYPASSRLS attribute (which Supabase does
-- not let the project owner grant). backup.sh checks this on every run and refuses to back up
-- empty-looking tables.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'plainhand_backup') then
    create role plainhand_backup login;
  end if;
end $$;
select format('alter role plainhand_backup with login password %L', :'backup_password') \gexec
alter role plainhand_backup set default_transaction_read_only = on;
grant usage on schema plainhand to plainhand_backup;
grant select on all tables in schema plainhand to plainhand_backup;
alter default privileges in schema plainhand grant select on tables to plainhand_backup;
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'plainhand' loop
    execute format('drop policy if exists plainhand_backup_read on plainhand.%I', t.tablename);
    execute format('create policy plainhand_backup_read on plainhand.%I for select to plainhand_backup using (true)', t.tablename);
  end loop;
end $$;
