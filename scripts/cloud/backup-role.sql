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

-- Exact row counts as the table owner sees them, for backup.sh to compare with what the
-- backup role sees in the same snapshot. A read policy that was later narrowed, or a
-- RESTRICTIVE policy added for everyone, makes the two differ and the backup fails
-- instead of producing a smaller backup that agrees with its own counts. The function
-- refuses to count a table where row level security still applies to its owner (FORCE
-- ROW LEVEL SECURITY, or a table owned by someone else), so it cannot under-count either.
create or replace function plainhand.backup_row_counts()
returns table (table_name text, row_count bigint)
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare t record;
begin
  for t in select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'plainhand' and c.relkind in ('r', 'p') order by c.relname loop
    if row_security_active(t.oid) then
      raise exception 'Row level security applies to % even for the database owner, so its rows cannot be counted', t.relname;
    end if;
    table_name := t.relname;
    execute format('select count(*) from plainhand.%I', t.relname) into row_count;
    return next;
  end loop;
end $$;
revoke all on function plainhand.backup_row_counts() from public;
grant execute on function plainhand.backup_row_counts() to plainhand_backup;
