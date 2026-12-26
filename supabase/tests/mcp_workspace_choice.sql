-- Checks for the mcp_workspace_choice migration: an AI assistant that signs in
-- gets its bot in the workspace the person chose, only where they may add one,
-- and never silently in the oldest. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
-- What a statement answers to this role, or its SQLSTATE and message.
create function pg_temp.as_role(p_role text, p_sql text) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('role', p_role, true);
  begin
    execute p_sql into got;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  return got;
end;
$$;
create function pg_temp.ask(p_user uuid, p_client uuid) returns jsonb language plpgsql as $$
declare got text := pg_temp.as_role('service_role', format('select public.hub_mcp_workspaces(%L, %L)', p_user, p_client));
begin
  return case when got like '{%' then got::jsonb else jsonb_build_object('error', got) end;
end;
$$;
create function pg_temp.choose(p_user uuid, p_client uuid, p_ws uuid) returns text language sql as $$
  select pg_temp.as_role('service_role', format('select public.hub_mcp_choose_workspace(%L, %L, %L)', p_user, p_client, p_ws));
$$;
-- The assistant's first call after a sign-in made now: '' and the bot is where it says, or the refusal.
create function pg_temp.call(p_user uuid, p_client uuid, p_later interval default '0') returns text language plpgsql as $$
declare s uuid := gen_random_uuid(); got text;
begin
  insert into auth.sessions (id, user_id, created_at, updated_at) values (s, p_user, now() + p_later, now());
  got := pg_temp.as_role('service_role', format('select public.hub_mcp_token_for(%L, %L, %L)', p_user, p_client, s));
  return case when got like '{%' then '' else got end;
end;
$$;
create function pg_temp.place(p_user uuid, p_client uuid) returns uuid language sql as $$
  select c.workspace_id from private.mcp_connectors m join public.connectors c on c.id = m.connector_id where m.user_id = p_user and m.client_id = p_client;
$$;
create function pg_temp.stop(p_user uuid, p_client uuid) returns void language sql as $$
  select public.hub_revoke_connector(p_user, (select connector_id from private.mcp_connectors where user_id = p_user and client_id = p_client), 'test');
$$;
create function pg_temp.workspace(p_owner uuid, p_name text, p_age interval) returns uuid language sql as $$
  with w as (insert into public.workspaces (name, owner_id, created_at) values (p_name, p_owner, now() - p_age) returning id),
       c as (insert into public.channels (workspace_id, name, created_by) select id, 'general', p_owner from w)
  select id from w;
$$;
create function pg_temp.client(p_name text) returns uuid language plpgsql as $$
declare c uuid := gen_random_uuid();
begin
  execute format('insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (%L, %L, ''http://localhost/cb'', ''authorization_code'', %L, ''none'')', c,
    (select e.enumlabel from pg_enum e join pg_attribute a on a.atttypid = e.enumtypid
      where a.attrelid = 'auth.oauth_clients'::regclass and a.attname = 'registration_type' order by e.enumsortorder limit 1), p_name);
  return c;
end;
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owns `old` and `new`, admin of `run_`, member of `joined`
  o uuid := gen_random_uuid();   -- owns `run_`, `joined` and `closed`
  m uuid := gen_random_uuid();   -- member of `joined` only
  n uuid := gen_random_uuid();   -- in no workspace
  g uuid := gen_random_uuid();   -- someone who goes
  c1 uuid := pg_temp.client('Assistant One'); c2 uuid := pg_temp.client('Assistant Two'); c3 uuid := pg_temp.client('Assistant Three');
  c4 uuid := pg_temp.client('Assistant Four'); c5 uuid := pg_temp.client('Assistant Five');
  old_ uuid; new_ uuid; run_ uuid; joined uuid; closed uuid; ws uuid; f text; r text; got text; a jsonb;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'choice-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, o, m, n, g]) i;
  run_ := pg_temp.workspace(o, 'Run', '9 days'); joined := pg_temp.workspace(o, 'Joined', '8 days'); closed := pg_temp.workspace(o, 'Closed', '7 days');
  old_ := pg_temp.workspace(u, 'Old', '6 days'); new_ := pg_temp.workspace(u, 'New', '1 day');
  insert into public.workspace_members (workspace_id, user_id, role) values (run_, u, 'admin'), (joined, u, 'member'), (joined, m, 'member');

  -- 1. Who may ask at all ------------------------------------------------------------
  foreach r in array array['anon', 'authenticated'] loop
    foreach f in array array['public.hub_mcp_workspaces(uuid,uuid,text)', 'public.hub_mcp_choose_workspace(uuid,uuid,uuid)', 'private.mcp_workspace_for(uuid,uuid,uuid)', 'private.mcp_live_bot(uuid,uuid)'] loop
      perform pg_temp.ok(f || ' is closed to ' || r, not has_function_privilege(r, f, 'execute'));
    end loop;
    perform pg_temp.ok('the choices are closed to ' || r, not has_table_privilege(r, 'private.mcp_workspace_choices', 'select, insert, update, delete'));
  end loop;
  perform pg_temp.ok('and have row level security', (select relrowsecurity from pg_class where oid = 'private.mcp_workspace_choices'::regclass));

  -- 2. What the page is told -----------------------------------------------------------
  a := pg_temp.ask(u, c1);
  perform pg_temp.ok('own workspaces, the oldest first, then where they are admin; none where they are only a member',
    a->'workspaces' = jsonb_build_array(jsonb_build_object('id', old_, 'name', 'Old', 'mine', true), jsonb_build_object('id', new_, 'name', 'New', 'mine', true), jsonb_build_object('id', run_, 'name', 'Run', 'mine', false)), a::text);
  perform pg_temp.ok('nothing chosen, nothing connected, no problem', a->'chosen' = 'null' and a->'connected' = 'null' and a->'problem' = 'null', a::text);
  perform pg_temp.ok('and which assistant it is about', a->'client' = jsonb_build_object('id', c1, 'name', 'Assistant One'), a::text);
  a := pg_temp.ask(m, c1);
  perform pg_temp.ok('only a member elsewhere: none, and why', a->'workspaces' = '[]' and a->>'problem' = 'workspace_needed', a::text);
  a := pg_temp.ask(n, c1);
  perform pg_temp.ok('in none: none, and no problem', a->'workspaces' = '[]' and a->'problem' = 'null', a::text);
  update private.invite_settings set required_from = now() - interval '1 day';
  a := pg_temp.ask(n, c1);
  perform pg_temp.ok('... but where codes are needed, that', a->>'problem' = 'invite_required', a::text);
  update private.invite_settings set required_from = null;
  perform pg_temp.ok('an unknown assistant', pg_temp.ask(u, gen_random_uuid())->>'error' like 'P0002%');

  -- An assistant that was allowed before: Auth names only the authorization.
  insert into auth.oauth_authorizations (id, authorization_id, client_id, user_id, redirect_uri, scope) values (gen_random_uuid(), 'choice-auth-1', c1, u, 'http://localhost/cb', 'email');
  got := pg_temp.as_role('service_role', format('select public.hub_mcp_workspaces(%L, null, %L)', u, 'choice-auth-1'));
  perform pg_temp.ok('the one who answers an authorization learns whose it is', got like '{%' and got::jsonb->'client'->>'id' = c1::text, got);
  got := pg_temp.as_role('service_role', format('select public.hub_mcp_workspaces(%L, null, %L)', o, 'choice-auth-1'));
  perform pg_temp.ok('nobody else does', got like 'P0002%', got);

  -- 3. Choosing ---------------------------------------------------------------------------
  foreach ws in array array[joined, closed, gen_random_uuid()] loop
    got := pg_temp.choose(u, c1, ws);
    perform pg_temp.ok('not where they are a member, a stranger, or that is none', got like '42501%', got);
  end loop;
  got := pg_temp.choose(u, c1, null);
  perform pg_temp.ok('nor nothing', got like '42501%', got);
  perform pg_temp.ok('and nothing is written down', not exists (select 1 from private.mcp_workspace_choices where user_id = u));
  got := pg_temp.choose(u, gen_random_uuid(), new_);
  perform pg_temp.ok('nor for an unknown assistant', got like 'P0002%', got);
  perform pg_temp.choose(u, c1, old_);
  got := pg_temp.choose(u, c1, new_);
  perform pg_temp.ok('allowed twice before the first call: the last choice counts', got like '{%' and pg_temp.ask(u, c1)->>'chosen' = new_::text, got);
  perform pg_temp.ok('it is theirs alone', pg_temp.ask(o, c1)->'chosen' = 'null' and pg_temp.ask(u, c2)->'chosen' = 'null');
  got := pg_temp.call(u, c1);
  perform pg_temp.ok('the bot is made in the newer workspace, as chosen', got = '' and pg_temp.place(u, c1) = new_, got || pg_temp.place(u, c1));
  perform pg_temp.ok('in its #general', exists (select 1 from public.channel_members x join public.agents g on g.id = x.agent_id join public.channels ch on ch.id = x.channel_id
    where g.workspace_id = new_ and g.handle = 'assistant-one' and ch.name = 'general'));
  perform pg_temp.ok('and nowhere else', (select count(*) from public.agents where handle = 'assistant-one' and workspace_id in (old_, new_, run_, joined, closed)) = 1);

  -- 4. While it is connected it stays --------------------------------------------------------
  a := pg_temp.ask(u, c1);
  perform pg_temp.ok('the page is told where it is', a->'connected' = jsonb_build_object('workspace_id', new_, 'workspace_name', 'New', 'handle', 'assistant-one', 'display_name', 'Assistant One'), a::text);
  got := pg_temp.choose(u, c1, old_);
  perform pg_temp.ok('another workspace can''t be chosen for it', got like '55000 mcp_connected%', got);
  got := pg_temp.choose(u, c1, new_);
  perform pg_temp.ok('its own can', got like '{%', got);
  update private.mcp_workspace_choices set workspace_id = old_ where user_id = u and client_id = c1;
  got := pg_temp.call(u, c1);
  perform pg_temp.ok('and a new sign-in finds it where it was', got = '' and pg_temp.place(u, c1) = new_, got);

  -- 5. Revoked ----------------------------------------------------------------------------------
  update private.mcp_workspace_choices set workspace_id = new_ where user_id = u and client_id = c1;
  perform pg_temp.stop(u, c1);
  got := pg_temp.call(u, c1, '-1 hour');
  perform pg_temp.ok('a sign-in from before does not bring it back, chosen or not', got like '28000%', got);
  a := pg_temp.ask(u, c1);
  perform pg_temp.ok('the page asks again, and knows the choice', a->'connected' = 'null' and a->>'chosen' = new_::text, a::text);
  got := pg_temp.choose(u, c1, old_);
  perform pg_temp.ok('now another can be chosen', got like '{%', got);
  got := pg_temp.call(u, c1, '1 second');
  perform pg_temp.ok('and the new sign-in''s bot is there', got = '' and pg_temp.place(u, c1) = old_, got);

  -- 6. Without a choice: a page from before this --------------------------------------------------
  got := pg_temp.call(u, c2);
  perform pg_temp.ok('a new assistant goes into the oldest own one, as before', got = '' and pg_temp.place(u, c2) = old_, got);
  perform pg_temp.stop(u, c1);
  update private.mcp_workspace_choices set workspace_id = new_ where user_id = u and client_id = c1;
  got := pg_temp.call(u, c1, '1 second');
  perform pg_temp.stop(u, c1);
  delete from private.mcp_workspace_choices where user_id = u and client_id = c1;
  got := got || pg_temp.call(u, c1, '1 second');
  perform pg_temp.ok('one that was revoked goes back to where it was', got = '' and pg_temp.place(u, c1) = new_, got);

  -- 7. A choice that is no longer good ----------------------------------------------------------------
  perform pg_temp.choose(u, c3, run_);
  update public.workspace_members set role = 'member' where workspace_id = run_ and user_id = u;
  a := pg_temp.ask(u, c3);
  perform pg_temp.ok('made a member there: not offered, not chosen', a->'chosen' = 'null' and not a->'workspaces' @> jsonb_build_array(jsonb_build_object('id', run_)), a::text);
  got := pg_temp.call(u, c3);
  perform pg_temp.ok('with several others it is refused, not put into the oldest', got like '42501 workspace_choose%' and pg_temp.place(u, c3) is null, got);
  got := pg_temp.choose(u, c3, new_);
  perform pg_temp.ok('choosing again helps', got like '{%' and pg_temp.call(u, c3) = '' and pg_temp.place(u, c3) = new_, got);

  update public.workspace_members set role = 'admin' where workspace_id in (run_, joined) and user_id = u;
  perform pg_temp.choose(u, c4, joined);
  delete from public.workspaces where id = joined;
  perform pg_temp.ok('the workspace is deleted: that one was chosen is still known', exists (select 1 from private.mcp_workspace_choices where user_id = u and client_id = c4 and workspace_id is null));
  got := pg_temp.call(u, c4);
  perform pg_temp.ok('and it is refused as well', got like '42501 workspace_choose%', got);

  insert into public.workspace_members (workspace_id, user_id, role) values (run_, m, 'admin'), (closed, m, 'admin');
  perform pg_temp.choose(m, c5, run_);
  update public.workspace_members set role = 'member' where workspace_id = run_ and user_id = m;
  got := pg_temp.call(m, c5);
  perform pg_temp.ok('only one is left: they did not choose that one, so it is refused too', got like '42501 workspace_choose%' and pg_temp.place(m, c5) is null, got);
  got := pg_temp.choose(m, c5, closed);
  perform pg_temp.ok('and goes there once they say so', got like '{%' and pg_temp.call(m, c5) = '' and pg_temp.place(m, c5) = closed, got);

  -- 8. None ----------------------------------------------------------------------------------------------
  got := pg_temp.call(n, c1);
  perform pg_temp.ok('someone in no workspace gets one, as before', got = '' and exists (select 1 from public.workspaces where owner_id = n and id = pg_temp.place(n, c1)), got);

  -- 9. The account goes -----------------------------------------------------------------------------------
  insert into public.workspace_members (workspace_id, user_id, role) values (closed, g, 'admin');
  got := pg_temp.choose(g, c1, closed);
  delete from auth.users where id = g;
  perform pg_temp.ok('its choices go with it', got like '{%' and not exists (select 1 from private.mcp_workspace_choices where user_id = g) and exists (select 1 from private.mcp_workspace_choices where user_id = u));

  if exists (select 1 from pg_temp.fails) then
    raise exception 'mcp_workspace_choice: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'mcp_workspace_choice: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
