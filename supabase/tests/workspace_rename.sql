-- Checks for 20261225205000_workspace_rename.sql: only the owner renames the
-- workspace, only through the hub, and each change is in the audit log once.
-- Runs in one transaction that is rolled back. Every check prints PASS or FAIL;
-- the last line is "workspace_rename: all n checks passed", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/workspace_rename.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;

create temp table ids (k text primary key, id uuid not null default gen_random_uuid());
create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from ids where k = p $$;
-- Runs one statement as a role: the text a query gives, 'ok:<rows>' for anything
-- else, or the SQLSTATE. {name} becomes that fixture's uuid.
create function pg_temp.run(p_role text, p_who text, p_sql text, p_client boolean default false) returns text language plpgsql as $$
declare r record; out text; n int; s text := p_sql;
begin
  for r in select * from ids loop s := replace(s, '{' || r.k || '}', quote_literal(r.id)); end loop;
  begin
    perform set_config('request.jwt.claims', (jsonb_build_object('sub', pg_temp.id(p_who), 'role', p_role)
      || case when p_client then '{"client_id": "some-app"}' else '{}' end::jsonb)::text, true);
    perform set_config('role', p_role, true);
    if s ~* '^\s*select' then execute s into out; else execute s; get diagnostics n = row_count; out := 'ok:' || n; end if;
    perform set_config('role', 'none', true);
    return out;
  exception when others then
    return sqlstate;
  end;
end $$;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want)) $$;
-- As the api function calls the hub: the name it gives back, or the SQLSTATE. p_who null: no caller.
create function pg_temp.rename(p_who text, p_new text, p_ws text default '{ws}') returns text language sql as $$
  select pg_temp.run('service_role', null, format('select public.hub_rename_workspace(%s, %s, %L)->>''name''',
    coalesce('{' || p_who || '}', 'null'), p_ws, p_new)) $$;
create function pg_temp.name_now() returns text language sql as $$
  select name from public.workspaces where id = pg_temp.id('ws') $$;
create function pg_temp.logged() returns text language sql as $$
  select count(*)::text from public.audit_log where action = 'workspace.renamed' $$;

insert into ids (k) values ('owner'), ('admin'), ('member'), ('b_owner'), ('stranger');
insert into auth.users (id, email, aud, role) select id, k || '@rename.test.invalid', 'authenticated', 'authenticated' from ids;
insert into ids select 'ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid;
insert into ids select 'ws_b', (public.hub_bootstrap(pg_temp.id('b_owner'))->'workspace'->>'id')::uuid;
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('ws'), pg_temp.id('admin'), 'admin'), (pg_temp.id('ws'), pg_temp.id('member'), 'member');
update public.workspaces set name = 'Before' where id = pg_temp.id('ws');

-- ---- who may not ------------------------------------------------------------
select pg_temp.want(who || ' cannot rename the workspace', pg_temp.rename(who, 'Taken over'), '42501')
  from unnest(array['admin', 'member', 'b_owner', 'stranger']) who;
select pg_temp.want('no caller is refused', pg_temp.rename(null, 'Taken over'), '42501');
select pg_temp.want('no workspace is refused', pg_temp.rename('owner', 'x', 'null'), '42501');
select pg_temp.want('a workspace that isn''t there is refused the same way', pg_temp.rename('owner', 'x', 'gen_random_uuid()'), '42501');
select pg_temp.want('who may not rename is told so, not that the name is bad', pg_temp.rename('admin', ''), '42501');
select pg_temp.want('nobody renames it past the hub: ' || who, pg_temp.run('authenticated', who,
  $$update public.workspaces set name = 'Direct' where id = {ws}$$), '42501')
  from unnest(array['owner', 'admin', 'member']) who;
select pg_temp.want('no policy lets anyone update a workspace', count(*)::text, '0') from pg_policies
  where schemaname = 'public' and tablename = 'workspaces' and cmd = 'UPDATE';
select pg_temp.want('signed-in people cannot call the hub, not even the owner', pg_temp.run('authenticated', 'owner',
  $$select public.hub_rename_workspace({owner}, {ws}, 'Direct')::text$$), '42501');
select pg_temp.want(format('%s may call the function: %s', who, may),
  has_function_privilege(who, to_regprocedure('public.hub_rename_workspace(uuid, uuid, text)'), 'execute')::text, may)
  from (values ('anon', 'false'), ('authenticated', 'false'), ('service_role', 'true')) v (who, may);

-- ---- what a name may be -----------------------------------------------------
select pg_temp.want('refused as a name: ' || what, pg_temp.rename('owner', bad), '22023')
  from (values ('nothing', null), ('empty', ''), ('spaces', E' \t\n '), ('ideographic spaces', U&'\3000\3000'),
               ('zero-width', U&'\200B\FEFF'), ('81 characters', repeat('字', 81))) v (what, bad);
select pg_temp.want('after all that the name is as before', pg_temp.name_now(), 'Before');
select pg_temp.want('and the log has no renaming', pg_temp.logged(), '0');

-- ---- the owner renames ------------------------------------------------------
select pg_temp.want('the owner renames it, spaces around the name are dropped',
  pg_temp.rename('owner', U&'\3000  New name \3000'), 'New name');
select pg_temp.want('the new name is stored', pg_temp.name_now(), 'New name');
select pg_temp.want('the change is in the log: who, what, from, to',
  (select jsonb_agg(jsonb_build_object('ws', workspace_id, 'kind', actor_kind, 'who', actor_user_id, 'type', target_type, 'id', target_id, 'detail', detail))
     from public.audit_log where action = 'workspace.renamed')::text,
  jsonb_build_array(jsonb_build_object('ws', pg_temp.id('ws'), 'kind', 'human', 'who', pg_temp.id('owner'), 'type', 'workspace', 'id', pg_temp.id('ws'),
    'detail', '{"from": "Before", "to": "New name"}'::jsonb))::text);
select pg_temp.want('the same name again is fine', pg_temp.rename('owner', ' New name '), 'New name');
select pg_temp.want('and is not logged', pg_temp.logged(), '1');
select pg_temp.want('80 characters fit', pg_temp.rename('owner', ' ' || repeat('字', 80) || ' '), repeat('字', 80));
select pg_temp.want('that is one more in the log', pg_temp.logged(), '2');
select pg_temp.want('the other workspace keeps its name', (select count(*)::text from public.workspaces where id = pg_temp.id('ws_b') and name = 'New name'), '0');

-- ---- who reads it -----------------------------------------------------------
select pg_temp.want(format('%s reads %s of the 2 changes', who, n), pg_temp.run('authenticated', who,
  $$select count(*)::text from public.audit_log where workspace_id = {ws} and action = 'workspace.renamed'$$), n)
  from (values ('owner', '2'), ('admin', '2'), ('member', '0'), ('b_owner', '0')) v (who, n);
-- Realtime sends a change to those who may read the row.
select pg_temp.want('the table is published', count(*)::text, '1') from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'workspaces';
select pg_temp.want(format('%s sees the workspace: %s', who, n), pg_temp.run('authenticated', who,
  $$select count(*)::text from public.workspaces where id = {ws}$$), n)
  from (values ('owner', '1'), ('admin', '1'), ('member', '1'), ('b_owner', '0'), ('stranger', '0')) v (who, n);
select pg_temp.want('a bot signed in through OAuth as the owner does not', pg_temp.run('authenticated', 'owner',
  $$select count(*)::text from public.workspaces where id = {ws}$$, true), '0');
-- A new column goes out to every member: think about it before adding it here.
select pg_temp.want('what is sent', string_agg(a, ' ' order by a), 'created_at id name owner_id updated_at')
  from pg_publication_tables p, unnest(p.attnames) a where p.pubname = 'supabase_realtime' and p.tablename = 'workspaces';

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'workspace_rename: % of % checks FAILED', bad, total; end if;
  raise notice 'workspace_rename: all % checks passed', total;
end $$;
rollback;
