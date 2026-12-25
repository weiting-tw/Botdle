-- Checks for 20261224150936_bot_icons.sql: who may set a bot's own picture, on
-- which plan, who gets to see it, and what happens when the plan ends.
-- Runs in one transaction that is rolled back. Every check prints PASS or FAIL;
-- the last line is "BOT ICONS PASSED: n checks", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/bot_icons.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;

create temp table ids (k text primary key, id uuid not null default gen_random_uuid());
create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from ids where k = p $$;

-- Runs one statement as a role and gives its first value as text, or the SQLSTATE.
-- {name} in the statement becomes that fixture's uuid.
create function pg_temp.run(p_role text, p_who text, p_sql text, p_claims jsonb default '{}') returns text language plpgsql as $$
declare r record; v text; s text := p_sql;
begin
  for r in select * from ids loop s := replace(s, '{' || r.k || '}', quote_literal(r.id)); end loop;
  begin
    perform set_config('request.jwt.claims', case when p_who is null then '{}' else
      (jsonb_build_object('sub', pg_temp.id(p_who), 'role', p_role) || p_claims)::text end, true);
    perform set_config('role', p_role, true);
    execute s into v;
    perform set_config('role', 'none', true);
    return coalesce(v, 'null');
  exception when others then
    return sqlstate;
  end;
end $$;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want)) $$;
-- As the api function calls the hub.
create function pg_temp.hub(p_sql text) returns text language sql as $$ select pg_temp.run('service_role', null, p_sql) $$;
-- What a signed-in person's page reads.
create function pg_temp.icon(p_who text, p_bot text) returns text language sql as $$
  select pg_temp.run('authenticated', p_who, format('select a.icon from public.agents a where a.id = {%s}', p_bot)) $$;
create function pg_temp.file(p_who text, p_path text, p_claims jsonb default '{}') returns text language sql as $$
  select pg_temp.run('authenticated', p_who, format('select count(*) from storage.objects where name = %L', p_path), p_claims) $$;
create function pg_temp.state(p_who text, p_bot text, p_key text) returns text language sql as $$
  select pg_temp.hub(format('select public.hub_icon_state({%s}, {%s})->>%L', p_who, p_bot, p_key)) $$;
create function pg_temp.slot(p_who text, p_bot text) returns text language sql as $$
  select pg_temp.hub(format('select public.hub_icon_slot({%s}, {%s}, ''image/webp'')', p_who, p_bot)) $$;
create function pg_temp.set_icon(p_who text, p_bot text, p_path text) returns text language sql as $$
  select pg_temp.hub(format('select coalesce(public.hub_set_icon({%s}, {%s}, %L)->>''old'', ''-'')', p_who, p_bot, p_path)) $$;
create function pg_temp.upload(p_path text, p_at timestamptz default now()) returns text language sql as $$
  insert into storage.objects (bucket_id, name, metadata, created_at) values ('bot-icons', p_path, '{"size": 9000, "mimetype": "image/webp"}', p_at) returning name $$;
create function pg_temp.on_plan(p_who text, p_plan text, p_until timestamptz default null) returns void language sql as $$
  insert into private.account_plans (user_id, plan_id, expires_at) values (pg_temp.id(p_who), p_plan, p_until)
  on conflict (user_id) do update set plan_id = excluded.plan_id, expires_at = excluded.expires_at $$;

-- ---- fixtures: workspace A with one of each, workspace B ------------------
insert into ids (k) values ('owner'), ('admin'), ('member'), ('member2'), ('b_owner');
insert into auth.users (id, email, aud, role)
select id, k || '@icons.test.invalid', 'authenticated', 'authenticated' from ids;
insert into ids select 'ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid;
insert into ids select 'ws_b', (public.hub_bootstrap(pg_temp.id('b_owner'))->'workspace'->>'id')::uuid;
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('ws'), pg_temp.id('admin'), 'admin'), (pg_temp.id('ws'), pg_temp.id('member'), 'member'),
  (pg_temp.id('ws'), pg_temp.id('member2'), 'member');
insert into ids (k) values ('scout'), ('coder'), ('b_bot');
insert into public.agents (id, workspace_id, handle, display_name, created_by) values
  (pg_temp.id('scout'), pg_temp.id('ws'), 'scout', 'Scout', pg_temp.id('member')),
  (pg_temp.id('coder'), pg_temp.id('ws'), 'coder', 'Coder', pg_temp.id('owner')),
  (pg_temp.id('b_bot'), pg_temp.id('ws_b'), 'far', 'Far', pg_temp.id('b_owner'));
create temp table f (k text primary key, path text);
insert into f select k, pg_temp.id(w) || '/' || gen_random_uuid() || '.webp'
  from (values ('one', 'ws'), ('two', 'ws'), ('other_ws', 'ws_b'), ('never', 'ws'), ('late', 'ws')) x (k, w);
create function pg_temp.f(p text) returns text language sql as $$ select path from f where k = p $$;
select pg_temp.upload(path) from f where k in ('one', 'two', 'other_ws') \g /dev/null

-- ---- while plans are not live -------------------------------------------
update private.plan_settings set enforce = false;
select pg_temp.on_plan('member', 'pro'), pg_temp.on_plan('b_owner', 'pro') \g /dev/null
select pg_temp.want('off: the state says no, also on Pro', pg_temp.state('member', 'scout', 'allowed'), 'false');
select pg_temp.want('off: no place to upload to', pg_temp.slot('member', 'scout'), '42501');
select pg_temp.want('off: no picture can be set', pg_temp.set_icon('member', 'scout', pg_temp.f('one')), '42501');
insert into private.bot_icons values (pg_temp.id('scout'), pg_temp.f('one'));
select pg_temp.want('off: a stored picture is not shown', pg_temp.icon('member', 'scout'), 'null');
select pg_temp.want('off: nor can its file be read', pg_temp.file('member', pg_temp.f('one')), '0');
delete from private.bot_icons;

-- ---- who, and on which plan ----------------------------------------------
update private.plan_settings set enforce = true;
select pg_temp.want('the owner of a bot on Pro may', pg_temp.state('member', 'scout', 'allowed'), 'true');
select pg_temp.want('and it is their own plan', pg_temp.state('member', 'scout', 'yours'), 'true');
select pg_temp.want('a slot is in the bot''s workspace, with a new name', (pg_temp.slot('member', 'scout') ~ ('^' || pg_temp.id('ws') || '/[0-9a-f-]{36}\.webp$'))::text, 'true');
select pg_temp.want('a bot whose owner is on Free may not', pg_temp.slot('owner', 'coder'), '42501');
select pg_temp.want('the state says so', pg_temp.state('owner', 'coder', 'allowed'), 'false');
select pg_temp.on_plan('admin', 'pro') \g /dev/null
select pg_temp.want('an admin''s own Pro does not count for someone else''s bot', pg_temp.slot('admin', 'coder'), '42501');
select pg_temp.want('another member may not touch it', pg_temp.slot('member2', 'scout'), '42501');
select pg_temp.want('nor ask about it', pg_temp.state('member2', 'scout', 'allowed'), '42501');
select pg_temp.want('nor take it away', pg_temp.set_icon('member2', 'scout', null), '42501');
select pg_temp.want('nor someone from another workspace', pg_temp.set_icon('b_owner', 'scout', pg_temp.f('other_ws')), '42501');
select pg_temp.want('no such bot', pg_temp.slot('member', 'ws'), 'P0002');
select pg_temp.want('a file that was not uploaded is refused', pg_temp.set_icon('member', 'scout', pg_temp.f('never')), 'P0002');
select pg_temp.want('a file of another workspace is refused', pg_temp.set_icon('member', 'scout', pg_temp.f('other_ws')), 'P0002');
select pg_temp.want('the bot''s owner sets a picture', pg_temp.set_icon('member', 'scout', pg_temp.f('one')), '-');

-- ---- who sees it ----------------------------------------------------------
select pg_temp.want('a member in no channel with the bot is not told of it', pg_temp.icon('member2', 'scout'), 'null');
select pg_temp.want('... nor can read the file', pg_temp.file('member2', pg_temp.f('one')), '0');
insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
select c.workspace_id, c.id, 'human', pg_temp.id(k), 'post' from public.channels c, unnest(array['member', 'member2']) k
 where c.workspace_id = pg_temp.id('ws') and c.name = 'general';
insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission)
select c.workspace_id, c.id, 'agent', pg_temp.id(k), 'post' from public.channels c, unnest(array['scout', 'coder']) k
 where c.workspace_id = pg_temp.id('ws') and c.name = 'general';
select pg_temp.want('everyone in a channel with the bot is told of it', pg_temp.icon('member2', 'scout'), pg_temp.f('one'));
select pg_temp.want('and can read the file', pg_temp.file('member2', pg_temp.f('one')), '1');
select pg_temp.want('a bot without one has none', pg_temp.icon('member2', 'coder'), 'null');
select pg_temp.want('someone else sees no bot at all', pg_temp.icon('b_owner', 'scout'), 'null');
select pg_temp.want('not with a made-up row either', pg_temp.run('authenticated', 'b_owner', 'select public.icon(jsonb_populate_record(null::public.agents, jsonb_build_object(''id'', {scout})))'), 'null');
select pg_temp.want('and cannot read the file', pg_temp.file('b_owner', pg_temp.f('one')), '0');
select pg_temp.want('nor can a connected app with the person''s sign-in', pg_temp.file('member', pg_temp.f('one'), '{"client_id": "x"}'), '0');
select pg_temp.want('nor someone not signed in', pg_temp.run('anon', null, format('select count(*) from storage.objects where name = %L', pg_temp.f('one'))), '0');
select pg_temp.want('a file that no bot has can''t be read', pg_temp.file('member', pg_temp.f('two')), '0');
insert into storage.objects (bucket_id, name) values ('attachments', pg_temp.f('one'));
select pg_temp.want('attachments stay closed, also with the same name', pg_temp.file('member', pg_temp.f('one')), '1');

-- ---- only through the hub -------------------------------------------------
select pg_temp.want('people can''t read the table', pg_temp.run('authenticated', 'member', 'select count(*) from private.bot_icons'), '42501');
select pg_temp.want('nor write it', pg_temp.run('authenticated', 'member', 'delete from private.bot_icons'), '42501');
select pg_temp.want('nor call the hub''s functions', pg_temp.run('authenticated', 'member', 'select public.hub_set_icon({member}, {scout}, null)'), '42501');
select pg_temp.want('nor put a file there', pg_temp.run('authenticated', 'member', format('insert into storage.objects (bucket_id, name) values (''bot-icons'', %L) returning name', pg_temp.f('never'))), '42501');
select pg_temp.want('nor change one', pg_temp.run('authenticated', 'member', 'with x as (update storage.objects set name = ''x'' where bucket_id = ''bot-icons'' returning 1) select count(*) from x'), '0');
-- Storage's own trigger refuses every direct delete; without this the check never gets to our policies.
select set_config('storage.allow_delete_query', 'true', true) \g /dev/null
select pg_temp.want('nor delete one', pg_temp.run('authenticated', 'member', 'with x as (delete from storage.objects where bucket_id = ''bot-icons'' returning 1) select count(*) from x'), '0');
select pg_temp.want('the bucket is private, small and takes no SVG',
  (select format('%s %s %s', public, file_size_limit, allowed_mime_types) from storage.buckets where id = 'bot-icons'), 'f 307200 {image/webp,image/png}');

-- ---- another picture, and when the plan ends --------------------------------
select pg_temp.want('an admin replaces it and gets the old file to delete', pg_temp.set_icon('admin', 'scout', pg_temp.f('two')), pg_temp.f('one'));
select pg_temp.want('the new one is shown', pg_temp.icon('member', 'scout'), pg_temp.f('two'));
select pg_temp.want('the old file can''t be read any more', pg_temp.file('member', pg_temp.f('one')), '0');
select pg_temp.want('the same one again leaves nothing to delete', pg_temp.set_icon('member', 'scout', pg_temp.f('two')), '-');
select pg_temp.on_plan('member', 'pro', now()) \g /dev/null
select pg_temp.want('plan over: the built-in face', pg_temp.icon('member', 'scout'), 'null');
select pg_temp.want('plan over: the file can''t be read', pg_temp.file('member', pg_temp.f('two')), '0');
select pg_temp.want('plan over: no new picture', pg_temp.set_icon('member', 'scout', pg_temp.f('one')), '42501');
select pg_temp.want('plan over: it is still stored', pg_temp.state('member', 'scout', 'stored'), 'true');
select pg_temp.on_plan('member', 'pro') \g /dev/null
select pg_temp.want('back on the plan: there again', pg_temp.icon('member', 'scout'), pg_temp.f('two'));
update private.plans set own_icon = false where id = 'pro';
select pg_temp.want('the plan''s row decides', pg_temp.icon('member', 'scout'), 'null');
update private.plans set own_icon = true where id = 'pro';
delete from public.workspace_members where workspace_id = pg_temp.id('ws') and user_id = pg_temp.id('member');
select pg_temp.want('its owner left: now the workspace owner''s plan counts', pg_temp.icon('member2', 'scout'), 'null');
select pg_temp.want('and who left can''t change it', pg_temp.slot('member', 'scout'), '42501');
select pg_temp.want('the workspace owner takes it away on any plan', pg_temp.set_icon('owner', 'scout', null), pg_temp.f('two'));
select pg_temp.want('nothing is stored then', pg_temp.state('owner', 'scout', 'stored'), 'false');
select pg_temp.want('taking away nothing is fine', pg_temp.set_icon('owner', 'scout', null), '-');
select pg_temp.want('each change is in the audit log, once, without the file''s name',
  (select string_agg(action, ' ' order by id) || ' ' || bool_or(detail::text like '%/%') from public.audit_log where target_id = pg_temp.id('scout')::text and action like 'agent.icon%'),
  'agent.icon_changed agent.icon_changed agent.icon_changed agent.icon_removed false');

-- ---- files nobody needs ----------------------------------------------------
create function pg_temp.orphans(p_key text) returns text language sql as $$
  select pg_temp.hub(format('select coalesce((select string_agg(f.k, '' '' order by f.k) from jsonb_array_elements_text(public.hub_icon_orphans(%L)) o join f on f.path = o), ''-'')', p_key)) $$;
grant select on f to service_role;
select set_config('t.key', (select decrypted_secret from vault.decrypted_secrets where name = 'botdle_attachment_sweep_key'), true) \g /dev/null
select pg_temp.on_plan('owner', 'pro') \g /dev/null
select pg_temp.set_icon('owner', 'coder', pg_temp.f('one')) \g /dev/null
select pg_temp.want('the clean-up needs its key', pg_temp.orphans('wrong'), '28000');
select pg_temp.want('a file just uploaded is left alone', pg_temp.orphans(current_setting('t.key')), '-');
update storage.objects set created_at = now() - interval '2 hours' where bucket_id = 'bot-icons';
select pg_temp.want('older ones that no bot has are listed, the one in use is not', pg_temp.orphans(current_setting('t.key')), 'other_ws two');
select pg_temp.on_plan('owner', 'free') \g /dev/null
select pg_temp.want('one that is kept for a plan to come back is not listed', pg_temp.orphans(current_setting('t.key')), 'other_ws two');
select pg_temp.hub('select public.hub_delete_agent({owner}, {coder})') \g /dev/null
select pg_temp.on_plan('owner', 'pro') \g /dev/null
select pg_temp.want('a deleted bot has no picture', pg_temp.icon('owner', 'coder'), 'null');
select pg_temp.want('and its file goes too', pg_temp.orphans(current_setting('t.key')), 'one other_ws two');

-- ---- what the page is told -------------------------------------------------
select pg_temp.want('the plans say which has it',
  (select string_agg((p->>'id') || ' ' || (p->>'own_icon'), ', ' order by p->>'id') from jsonb_array_elements(public.hub_plan_status(pg_temp.id('owner'))->'plans') p), 'free false, pro true');

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  ' || detail end from results order by n;
do $$ begin if exists (select 1 from results where not ok) then raise exception 'bot icons: % failed', (select count(*) from results where not ok); end if; end $$;
select 'BOT ICONS PASSED: ' || count(*) || ' checks' from results;
rollback;
