-- Who can read the audit log, that nobody signed in can change it, and
-- 20261224091657_audit_people.sql (names for the page that shows it).
-- Runs in one transaction that is rolled back. Every check prints PASS or FAIL;
-- the last line is "AUDIT VIEW PASSED: n checks", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/audit_view.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;

create temp table ids (k text primary key, id uuid not null default gen_random_uuid());
create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from ids where k = p $$;
-- Runs a query that gives one text as a role: the text, or the SQLSTATE.
-- {name} becomes that fixture's uuid. p_client: an OAuth client's token.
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

insert into ids (k) values ('owner'), ('admin'), ('member'), ('gone'), ('b_owner'), ('stranger'), ('quiet');
insert into auth.users (id, email, aud, role, raw_user_meta_data)
select id, k || '.name@audit.test.invalid', 'authenticated', 'authenticated', '{"full_name": "owner.name", "name": "owner.name"}' from ids;
insert into ids select 'ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid;
insert into ids select 'ws_b', (public.hub_bootstrap(pg_temp.id('b_owner'))->'workspace'->>'id')::uuid;
insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws'), pg_temp.id('admin'), 'admin'),
  (pg_temp.id('ws'), pg_temp.id('member'), 'member'), (pg_temp.id('ws'), pg_temp.id('gone'), 'admin'),
  (pg_temp.id('ws'), pg_temp.id('quiet'), 'member');
insert into ids select 'general', id from public.channels where workspace_id = pg_temp.id('ws');
-- What people did themselves: owner, member and gone wrote a message, admin changed a
-- role below, quiet nothing at all.
insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
select pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id(k), 'hi' from unnest(array['owner', 'member', 'gone']) k;
-- What the hub writes, by the hub itself.
do $$ begin
  perform public.hub_set_member_role(pg_temp.id('owner'), pg_temp.id('ws'), pg_temp.id('quiet'), 'admin');   -- only an owner can
  perform public.hub_set_member_role(pg_temp.id('admin'), pg_temp.id('ws'), pg_temp.id('quiet'), 'member');
  perform public.hub_set_member_role(pg_temp.id('owner'), pg_temp.id('ws'), pg_temp.id('gone'), 'member');
  perform public.hub_remove_member(pg_temp.id('owner'), pg_temp.id('ws'), pg_temp.id('gone'));
end $$;

-- ---- who reads the log ------------------------------------------------------
create function pg_temp.reads(p_who text, p_role text default 'authenticated', p_client boolean default false) returns text language sql as $$
  select pg_temp.run(p_role, p_who, 'select count(*)::text from public.audit_log where workspace_id = {ws}', p_client) $$;
select pg_temp.want('owner reads all of the log', pg_temp.reads('owner'), (select count(*)::text from public.audit_log where workspace_id = pg_temp.id('ws') having count(*) >= 3));
select pg_temp.want('admin reads all of the log', pg_temp.reads('admin'), (select count(*)::text from public.audit_log where workspace_id = pg_temp.id('ws') having count(*) >= 3));
select pg_temp.want('member reads nothing', pg_temp.reads('member'), '0');
select pg_temp.want('a removed member reads nothing', pg_temp.reads('gone'), '0');
select pg_temp.want('the owner of another workspace reads nothing', pg_temp.reads('b_owner'), '0');
select pg_temp.want('someone in no workspace reads nothing', pg_temp.reads('stranger'), '0');
select pg_temp.want('a bot signed in through OAuth as the owner reads nothing', pg_temp.reads('owner', 'authenticated', true), '0');
select pg_temp.want('not signed in: refused', pg_temp.reads(null, 'anon'), '42501');
select pg_temp.want('no Realtime for the log', count(*)::text, '0') from pg_publication_tables where tablename = 'audit_log';

-- ---- nobody writes it -------------------------------------------------------
select pg_temp.want(format('%s cannot %s', who, left(sql, 6)), pg_temp.run('authenticated', who, sql), '42501')
  from unnest(array['owner', 'admin', 'member']) who,
       unnest(array[$$insert into public.audit_log (workspace_id, actor_kind, action) values ({ws}, 'human', 'member.removed')$$,
                    $$update public.audit_log set action = 'x.y' where workspace_id = {ws}$$,
                    $$delete from public.audit_log where workspace_id = {ws}$$]) sql;
select pg_temp.want(format('not even the server can %s', left(sql, 6)), pg_temp.run('service_role', null, sql), '42501')
  from unnest(array[$$update public.audit_log set action = 'x.y' where workspace_id = {ws}$$, $$delete from public.audit_log where workspace_id = {ws}$$]) sql;

-- ---- names ------------------------------------------------------------------
create function pg_temp.names(p_who text, p_ws text default 'ws', p_role text default 'authenticated', p_client boolean default false) returns text language sql as $$
  select pg_temp.run(p_role, p_who, format($q$select string_agg(coalesce(name, '?') || ':' || coalesce(role::text, '-'), ' ' order by name) from public.audit_people({%s})$q$, p_ws), p_client) $$;
create function pg_temp.name_of(p_who text, p_ws text, p_whom text) returns text language sql as $$
  select pg_temp.run('authenticated', p_who, format('select coalesce(name, ''?'') || '':'' || coalesce(role::text, ''-'') from public.audit_people({%s}) where user_id = {%s}', p_ws, p_whom)) $$;
select pg_temp.want('owner gets the names, removed people too, by e-mail and not by the name on their sign-in account',
  pg_temp.names('owner'), 'admin.name:admin gone.name:- member.name:member owner.name:owner ?:member');
select pg_temp.want('admin gets them', pg_temp.names('admin'), 'admin.name:admin gone.name:- member.name:member owner.name:owner ?:member');
select pg_temp.want('not the whole address', pg_temp.run('authenticated', 'owner', $$select bool_or(p::text like '%@%')::text from public.audit_people({ws}) p$$), 'false');
select pg_temp.want('another workspace has its own people only', pg_temp.names('b_owner', 'ws_b'), 'b_owner.name:owner');
do $$ begin
  perform public.hub_set_member_name(pg_temp.id('owner'), pg_temp.id('ws'), 'Boss Lady');
  perform public.hub_set_member_name(pg_temp.id('admin'), pg_temp.id('ws'), 'Zed');
  perform public.hub_set_member_name(pg_temp.id('quiet'), pg_temp.id('ws'), 'Quiet One');
end $$;
select pg_temp.want('the name people gave themselves in the workspace comes first',
  (select string_agg(pg_temp.name_of('owner', 'ws', k), ' ' order by k) from unnest(array['admin', 'member', 'quiet']) k), 'Zed:admin member.name:member Quiet One:member');
do $$ begin perform public.hub_set_member_name(pg_temp.id('quiet'), pg_temp.id('ws'), null); end $$;
select pg_temp.want('setting and clearing it doesn''t give the address away', pg_temp.name_of('owner', 'ws', 'quiet'), '?:member');
-- Anyone can own a workspace and add a colleague's id to it: that gives no name.
insert into ids select 'ws_m', gen_random_uuid();
insert into public.workspaces (id, name, owner_id) values (pg_temp.id('ws_m'), 'mine', pg_temp.id('member'));
select pg_temp.want('a member cannot add the owner of this workspace to their own: people join by invite', pg_temp.run('authenticated', 'member',
  $$insert into public.workspace_members (workspace_id, user_id, role) values ({ws_m}, {owner}, 'member')$$), '42501');
insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws_m'), pg_temp.id('owner'), 'member');
select pg_temp.want('but learns no part of their address, and only the role they have there', pg_temp.name_of('member', 'ws_m', 'owner'), '?:member');
do $$ begin
  perform public.hub_set_member_role(pg_temp.id('member'), pg_temp.id('ws_m'), pg_temp.id('owner'), 'admin');
end $$;
select pg_temp.want('nor by doing something to them, which the log has', pg_temp.name_of('member', 'ws_m', 'owner'), '?:admin');
insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action) values (pg_temp.id('ws_m'), 'human', pg_temp.id('owner'), 'pairing.code_miss');
select pg_temp.want('nor by a wrong pairing code of theirs that was put down there', pg_temp.name_of('member', 'ws_m', 'owner'), '?:admin');
select pg_temp.want('who adds a person can''t say since when they are there', pg_temp.run('authenticated', 'member',
  $$insert into public.workspace_members (workspace_id, user_id, created_at) values ({ws_m}, {admin}, '1970-01-01')$$), '42501');
select pg_temp.want('nor the name they go by here', pg_temp.name_of('owner', 'ws', 'owner') || ' ' || pg_temp.name_of('member', 'ws_m', 'owner'), 'Boss Lady:owner ?:admin');
do $$ begin
  perform public.hub_remove_member(pg_temp.id('owner'), pg_temp.id('ws_m'), pg_temp.id('owner'));
end $$;
select pg_temp.want('nor when they leave', pg_temp.name_of('member', 'ws_m', 'owner'), '?:-');
select pg_temp.want('the role is the one in this workspace', pg_temp.name_of('owner', 'ws', 'member'), 'member.name:member');
insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, target_type, target_id)
values (pg_temp.id('ws_b'), 'human', pg_temp.id('b_owner'), 'x.y', 'user', 'not-a-uuid');
select pg_temp.want('a target that is no user id costs nobody their name', pg_temp.names('b_owner', 'ws_b'), 'b_owner.name:owner');
select pg_temp.want('member is refused the names', pg_temp.names('member'), '42501');
select pg_temp.want('a removed member is refused', pg_temp.names('gone'), '42501');
select pg_temp.want('the owner of another workspace is refused', pg_temp.names('b_owner'), '42501');
select pg_temp.want('no workspace is refused', pg_temp.run('authenticated', 'owner', 'select count(*)::text from public.audit_people(null)'), '42501');
select pg_temp.want('a bot signed in through OAuth as the owner is refused', pg_temp.names('owner', 'ws', 'authenticated', true), '42501');
select pg_temp.want('not signed in: refused the names', pg_temp.names(null, 'ws', 'anon'), '42501');
select pg_temp.want('nor may anon call it at all', has_function_privilege('anon', 'public.audit_people(uuid)', 'execute')::text, 'false');

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'AUDIT VIEW FAILED: % of % checks', bad, total; end if;
end $$;
select 'AUDIT VIEW PASSED: ' || count(*) || ' checks' from results;
rollback;
