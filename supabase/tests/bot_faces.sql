-- Checks for 20261224120040_bot_faces.sql: who can put a bot's face together, which
-- texts are refused, and what everyone reads afterwards.
-- Runs in one transaction that is rolled back. Every check prints PASS or FAIL;
-- the last line is "FACES PASSED: n checks", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/bot_faces.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;

create temp table ids (k text primary key, id uuid not null default gen_random_uuid());
create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from ids where k = p $$;

-- Runs one statement as a role and gives 'ok:<rows>' or the SQLSTATE.
-- {name} in the statement becomes that fixture's uuid.
create function pg_temp.run(p_role text, p_who text, p_sql text) returns text language plpgsql as $$
declare r record; n int; s text := p_sql;
begin
  for r in select * from ids loop s := replace(s, '{' || r.k || '}', quote_literal(r.id)); end loop;
  begin
    perform set_config('request.jwt.claims', case when p_who is null then '{}' else
      json_build_object('sub', pg_temp.id(p_who), 'role', p_role)::text end, true);
    perform set_config('role', p_role, true);
    execute s;
    get diagnostics n = row_count;
    perform set_config('role', 'none', true);
    return 'ok:' || n;
  exception when others then
    return sqlstate;
  end;
end $$;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want)) $$;
create function pg_temp.rls(p_name text, p_who text, p_sql text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('authenticated', p_who, p_sql), p_want) $$;
-- As the api function calls the hub.
create function pg_temp.dress(p_name text, p_who text, p_bot text, p_new text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('service_role', null, format('select public.hub_set_agent_face({%s}, {%s}, %L)', p_who, p_bot, p_new)), p_want) $$;
create function pg_temp.face_of(p text) returns text language sql as $$ select coalesce((select face from public.agents where id = pg_temp.id(p)), '-') $$;

-- ---- fixtures: workspace A with one of each, workspace B ------------------
insert into ids (k) values ('owner'), ('admin'), ('member'), ('member2'), ('b_owner'), ('b_admin');
insert into auth.users (id, email, aud, role)
select id, k || '@names.test.invalid', 'authenticated', 'authenticated' from ids;
insert into ids select 'ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid;
insert into ids select 'ws_b', (public.hub_bootstrap(pg_temp.id('b_owner'))->'workspace'->>'id')::uuid;
insert into ids select 'general', id from public.channels where workspace_id = pg_temp.id('ws') and name = 'general';
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('ws'), pg_temp.id('admin'), 'admin'), (pg_temp.id('ws'), pg_temp.id('member'), 'member'),
  (pg_temp.id('ws'), pg_temp.id('member2'), 'member'), (pg_temp.id('ws_b'), pg_temp.id('b_admin'), 'admin');
insert into ids (k) values ('scout'), ('coder'), ('gone'), ('b_bot');
insert into public.agents (id, workspace_id, handle, display_name, created_by, archived_at, deleted_at, deleted_handle) values
  (pg_temp.id('scout'), pg_temp.id('ws'), 'scout', 'Scout', pg_temp.id('member'), null, null, null),
  (pg_temp.id('coder'), pg_temp.id('ws'), 'claude-test', 'Coder', pg_temp.id('owner'), null, null, null),
  (pg_temp.id('gone'), pg_temp.id('ws'), 'deleted-1', 'Old Bot', pg_temp.id('owner'), now(), now(), 'old'),
  (pg_temp.id('b_bot'), pg_temp.id('ws_b'), 'far', 'Far', pg_temp.id('b_owner'), null, null, null);

select pg_temp.want('a bot starts without one', pg_temp.face_of('scout'), '-');
select pg_temp.dress('the owner of the bot chooses one', 'member', 'scout', ' 3 two none 5 smile visor ', 'ok:1');
select pg_temp.want('... without the spaces around it', pg_temp.face_of('scout'), '3 two none 5 smile visor');
select pg_temp.dress('an admin does', 'admin', 'scout', '0 one point 15 cat none', 'ok:1');
select pg_temp.dress('the workspace owner does', 'owner', 'scout', '1 nub none 2 oh mask', 'ok:1');
select pg_temp.dress('the same one again is no change', 'owner', 'scout', '1 nub none 2 oh mask', 'ok:1');
select pg_temp.dress('a member cannot for the bot of someone else', 'member', 'coder', '3 two none 5 smile visor', '42501');
select pg_temp.dress('an admin of another workspace cannot', 'b_admin', 'scout', '3 two none 5 smile visor', '42501');
select pg_temp.dress('a deleted bot has none', 'owner', 'gone', '3 two none 5 smile visor', 'P0002');
select pg_temp.dress('five parts are no face', 'owner', 'coder', '3 two none 5 smile', '22023');
select pg_temp.dress('nor is markup', 'owner', 'coder', '3 two none 5 smile <b>', '22023');
select pg_temp.dress('nor a second line', 'owner', 'coder', '3 two none 5 smile visor' || chr(10) || 'x', '22023');
select pg_temp.want('... and nothing of it was kept', pg_temp.face_of('coder'), '-');
select pg_temp.rls('everyone in the workspace reads it', 'member', $$select 1 from public.agents where id = {scout} and face = '1 nub none 2 oh mask'$$, 'ok:1');
select pg_temp.rls('... nobody else does', 'b_owner', 'select 1 from public.agents where id = {scout}', 'ok:0');
select pg_temp.dress('an empty text gives it its own face back', 'member', 'scout', '', 'ok:1');
select pg_temp.want('... as before', pg_temp.face_of('scout'), '-');
select pg_temp.want('the audit log has every change, and who', (select string_agg(format('%s>%s', coalesce(detail->>'from', '-'), coalesce(detail->>'to', '-')), ', ' order by id) from public.audit_log
  where workspace_id = pg_temp.id('ws') and action = 'agent.face_changed' and actor_user_id is not null and target_id = pg_temp.id('scout')::text),
  '->3 two none 5 smile visor, 3 two none 5 smile visor>0 one point 15 cat none, 0 one point 15 cat none>1 nub none 2 oh mask, 1 nub none 2 oh mask>-');
select pg_temp.rls('nobody sets one past the hub', 'owner', $$update public.agents set face = '1 nub none 2 oh mask' where id = {scout}$$, '42501');
select pg_temp.rls('... or calls the hub as someone else', 'member', $$select public.hub_set_agent_face({owner}, {coder}, '1 nub none 2 oh mask')$$, '42501');
select pg_temp.rls('... or adds a bot that has one', 'owner',
  $$insert into public.agents (workspace_id, handle, display_name, created_by, face) values ({ws}, 'new-one', 'New', {owner}, '1 nub none 2 oh mask')$$, '42501');
select pg_temp.rls('... only one without', 'owner', $$insert into public.agents (workspace_id, handle, display_name, created_by) values ({ws}, 'new-one', 'New', {owner})$$, 'ok:1');

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'FACES FAILED: % of % checks', bad, total; end if;
end $$;
select 'FACES PASSED: ' || count(*) || ' checks' from results;
rollback;
