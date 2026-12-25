-- Checks for the workspace_default_name migration: what a new workspace is
-- called. Run as the database owner on a scratch database that has every
-- migration applied; everything is rolled back. Runs every check, then raises
-- if any failed.
begin;
create temp table results (n serial, name text, ok boolean, detail text);
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
$$;
create function pg_temp.person(p_local text default 'p') returns uuid language sql as $$
  insert into auth.users (id, email, aud, role, email_confirmed_at, raw_user_meta_data)
  values (gen_random_uuid(), p_local || '-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated', now(),
    '{"name": "Metadata", "full_name": "Metadata"}') returning id;
$$;
-- A member of another person's workspace, under this name, joined that long ago.
create function pg_temp.member(p_user uuid, p_name text, p_ago interval default '0') returns void language plpgsql as $$
declare ws uuid;
begin
  insert into public.workspaces (name, owner_id) values ('Host', pg_temp.person('host')) returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role, display_name, created_at)
  values (ws, p_user, 'member', p_name, now() - p_ago);
end;
$$;
create function pg_temp.own(p_user uuid, p_lang text) returns text language sql as $$
  select public.hub_own_workspace(p_user, p_lang)->'workspace'->>'name';
$$;

do $test$
declare
  a uuid; b uuid; long_ text := repeat('名', 40); got text; l text; ws uuid;
begin
  -- Without a name: nothing from the e-mail address or the auth metadata.
  perform pg_temp.want('zh-Hant, no name', pg_temp.own(pg_temp.person('secretlocal'), 'zh-Hant'), '我的工作區');
  perform pg_temp.want('en, no name', pg_temp.own(pg_temp.person('secretlocal'), 'en'), 'My workspace');
  foreach l in array array['fr', 'zh', 'zh-hant', '', 'x''; --'] loop
    perform pg_temp.want('unknown lang is English: ' || l, pg_temp.own(pg_temp.person(), l), 'My workspace');
  end loop;
  perform pg_temp.want('null lang', pg_temp.own(pg_temp.person(), null), 'My workspace');
  perform pg_temp.want('no lang argument', public.hub_own_workspace(pg_temp.person())->'workspace'->>'name', 'My workspace');
  -- As PostgREST calls it, by name, from an api function of before and of now.
  perform pg_temp.want('hub_bootstrap, p_user_id only', public.hub_bootstrap(p_user_id => pg_temp.person())->'workspace'->>'name', 'My workspace');
  perform pg_temp.want('hub_bootstrap, p_lang', public.hub_bootstrap(p_user_id => pg_temp.person(), p_lang => 'zh-Hant')->'workspace'->>'name', '我的工作區');

  -- With a name from another workspace.
  a := pg_temp.person('secretlocal'); perform pg_temp.member(a, '小美');
  perform pg_temp.want('zh-Hant, with a name', pg_temp.own(a, 'zh-Hant'), '小美的工作區');
  b := pg_temp.person(); perform pg_temp.member(b, 'Ben');
  perform pg_temp.want('en, with a name', pg_temp.own(b, 'en'), 'Ben''s workspace');
  b := pg_temp.person(); perform pg_temp.member(b, 'Old', '3 days'); perform pg_temp.member(b, 'Newer', '2 days'); perform pg_temp.member(b, null, '1 day');
  perform pg_temp.want('the most recently joined that has a name', pg_temp.own(b, 'en'), 'Newer''s workspace');
  b := pg_temp.person('secretlocal'); perform pg_temp.member(b, null);
  perform pg_temp.want('a member without a name', pg_temp.own(b, 'en'), 'My workspace');
  perform pg_temp.want('the e-mail and the metadata are in no name', (select count(*)::text from public.workspaces where name ~* 'secretlocal|metadata|@'), '0');

  -- The longest name a person can have.
  foreach l in array array['zh-Hant', 'en'] loop
    b := pg_temp.person(); perform pg_temp.member(b, long_);
    got := pg_temp.own(b, l);
    perform pg_temp.want('40 characters, whole and within 80: ' || l, concat_ws(' ', position(long_ in got) = 1, char_length(got) <= 80), 't t');
  end loop;

  -- One that is there stays as it is.
  ws := (select id from public.workspaces where owner_id = a);
  perform pg_temp.want('asked again in another language: the same one', public.hub_own_workspace(a, 'en')->'workspace'->>'id', ws::text);
  perform pg_temp.want('... and hub_bootstrap', public.hub_bootstrap(a, 'en')->'workspace'->>'id', ws::text);
  perform pg_temp.want('... its name kept', (select name from public.workspaces where id = ws), '小美的工作區');
  update public.workspaces set name = 'My Botdle' where id = ws;
  perform pg_temp.want('one from before keeps its name', pg_temp.own(a, 'zh-Hant'), 'My Botdle');

  -- MCP sign-in says no language.
  b := pg_temp.person();
  ws := private.mcp_workspace(b);
  perform pg_temp.want('mcp_workspace: English', (select name from public.workspaces where id = ws), 'My workspace');
end $test$;

-- One function of each name, for the hub only.
select pg_temp.want(p.proname || ': ' || count(*) || ' function(s)', count(*)::text, '1') from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.proname in ('hub_own_workspace', 'hub_bootstrap') group by p.proname;
select pg_temp.want(f || ': only service_role',
    concat_ws(' ', has_function_privilege('anon', f, 'execute'), has_function_privilege('authenticated', f, 'execute'),
      has_function_privilege('service_role', f, 'execute'),
      (select count(*) from pg_proc p, aclexplode(p.proacl) x where p.oid = f::regprocedure and x.grantee = 0)), 'f f t 0')
  from (values ('public.hub_own_workspace(uuid, text)'), ('public.hub_bootstrap(uuid, text)')) v (f);

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'workspace_default_name: % of % checks FAILED', bad, total; end if;
  raise notice 'workspace_default_name: all % checks passed', total;
end $$;
rollback;
