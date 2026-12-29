-- Checks for the mcp_pick_workspace migration: an AI assistant that signs in again goes to the
-- workspace the person picks, leaves its bot as it is and finds it again; a sign-in from before
-- never reads or writes in the other workspace; what is refused changes nothing. Run as the
-- database owner on a scratch database that has every migration applied (e.g. `supabase start`);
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
-- A sign-in made now, and a call with one: the handle of the bot that answers and its workspace, or the refusal.
create function pg_temp.sign_in(p_user uuid) returns uuid language sql as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), p_user, clock_timestamp(), now()) returning id;
$$;
create function pg_temp.call(p_user uuid, p_client uuid, p_session uuid) returns text language plpgsql as $$
declare got text := pg_temp.as_role('service_role', format('select public.hub_mcp_token_for(%L, %L, %L)', p_user, p_client, p_session)); tok text; r jsonb;
begin
  if got not like '{%' then return got; end if;
  tok := got::jsonb->>'token';
  r := public.hub_bot_channels(tok);
  return format('@%s in %s', r->'you'->>'handle', r->'workspace'->>'name');
end;
$$;
create function pg_temp.bot(p_user uuid, p_client uuid, p_ws uuid) returns public.connectors language sql as $$
  select c from private.mcp_connectors m join public.connectors c on c.id = m.connector_id
   where m.user_id = p_user and m.client_id = p_client and c.workspace_id = p_ws;
$$;
create function pg_temp.waiting(p_connector uuid) returns integer language sql as $$
  select count(*)::integer from public.delivery_events where connector_id = p_connector and state = 'dispatched';
$$;
create function pg_temp.say(p_user uuid, p_ws uuid, p_body text) returns void language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  select p_ws, id, 'human', p_user, p_body from public.channels where workspace_id = p_ws and name = 'general';
$$;
-- All there is of someone's assistants: their connections, what is kept of them, and their bots.
create function pg_temp.all_of(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('m', (select jsonb_agg(to_jsonb(m) order by m.connector_id) from private.mcp_connectors m where m.user_id = p_user),
    'c', (select jsonb_agg(to_jsonb(c) order by c.id) from public.connectors c join private.mcp_connectors m on m.connector_id = c.id where m.user_id = p_user),
    'k', (select jsonb_agg(to_jsonb(k) - 'last_used_at' order by k.id) from public.connector_credentials k join private.mcp_connectors m on m.connector_id = k.connector_id where m.user_id = p_user),
    'a', (select jsonb_agg(to_jsonb(a) order by a.id) from public.agents a where a.created_by = p_user));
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
  u uuid := gen_random_uuid();   -- owns `home` and `work`, admin of `club`
  o uuid := gen_random_uuid();   -- owns `club`, admin of `home`
  k uuid := pg_temp.client('Helper');
  k2 uuid := pg_temp.client('Second');
  home uuid; work uuid; club uuid; s1 uuid; s2 uuid; s3 uuid; s4 uuid; tok text; got text; a jsonb; f text; r text;
  v uuid; gone uuid; own uuid;
  h public.connectors; w public.connectors; c public.connectors; n integer; before jsonb; ids uuid[];
begin
  insert into auth.users (id, email, aud, role)
  select i, 'pick-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, o]) i;
  home := pg_temp.workspace(u, 'Home', '9 days'); work := pg_temp.workspace(u, 'Work', '8 days'); club := pg_temp.workspace(o, 'Club', '7 days');
  insert into public.workspace_members (workspace_id, user_id, role) values (club, u, 'admin'), (home, o, 'admin');

  foreach r in array array['anon', 'authenticated'] loop
    foreach f in array array['private.mcp_lock(uuid,uuid)', 'private.mcp_bot_in(uuid,uuid,uuid)', 'private.mcp_usable_token(private.mcp_connectors)', 'private.mcp_put_away(private.mcp_connectors)', 'private.connectors_back()'] loop
      perform pg_temp.ok(f || ' is closed to ' || r, not has_function_privilege(r, f, 'execute'));
    end loop;
  end loop;

  -- 1. The first time, then again with the same choice ---------------------------------------
  perform pg_temp.choose(u, k, home); s1 := pg_temp.sign_in(u);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('the first sign-in: a bot where they chose', got = '@helper in Home', got);
  h := pg_temp.bot(u, k, home);
  update public.agents set display_name = 'My helper', duty = 'Looks things up' where id = h.agent_id;
  perform pg_temp.say(u, home, '@helper one');
  got := pg_temp.choose(u, k, home); s2 := pg_temp.sign_in(u);
  perform pg_temp.ok('its own workspace can be chosen again', got like '{%', got);
  got := pg_temp.call(u, k, s2) || pg_temp.call(u, k, s1);
  perform pg_temp.ok('nothing changes: the same bot for both sign-ins, and what waited waits', got = '@helper in Home@helper in Home'
    and (pg_temp.bot(u, k, home)).id = h.id and pg_temp.waiting(h.id) = 1 and (select count(*) from private.mcp_connectors where user_id = u) = 1, got);

  -- 2. Another one is chosen, and it goes no further ----------------------------------------------
  before := to_jsonb(pg_temp.bot(u, k, home));
  got := pg_temp.choose(u, k, work);
  perform pg_temp.ok('another workspace can be chosen while it is connected', got like '{%', got);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('chosen and not finished: the earlier sign-ins go on where they are', got = '@helper in Home'
    and to_jsonb(pg_temp.bot(u, k, home)) = before and (pg_temp.bot(u, k, work)).id is null, got);
  a := pg_temp.ask(u, k);
  perform pg_temp.ok('and the page says so', a->'connected'->>'workspace_name' = 'Home' and a->>'chosen' = work::text, a::text);

  -- 3. It changes ------------------------------------------------------------------------------------
  tok := public.hub_mcp_token_for(u, k, s1)->>'token';
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  values ('sub_pick', h.id, 'mention.created', '{}', 'https://hook.example/x', vault.create_secret('whsec_x', 'botdle_sub_pick', ''), now(), now() + interval '1 hour');
  s3 := pg_temp.sign_in(u);
  got := pg_temp.call(u, k, s3);
  perform pg_temp.ok('the new sign-in is where they chose', got = '@helper in Work', got);
  w := pg_temp.bot(u, k, work);
  foreach s4 in array array[s1, s2] loop
    got := pg_temp.call(u, k, s4);
    perform pg_temp.ok('a sign-in from before gets nothing there: it is told to sign in again', got like '28000 mcp_moved: %sign in again%' and got not like '%Work%', got);
  end loop;
  got := pg_temp.call(u, k, null);
  perform pg_temp.ok('nor does one that is not known', got like '28000 mcp_moved%', got);
  got := pg_temp.as_role('service_role', format('select public.hub_send_message(%L, %L, ''x'', ''k1'', null, null)', tok, (select id from public.channels where workspace_id = home)));
  perform pg_temp.ok('nor a call on its way with the token of before', got like '28000%', got);
  got := pg_temp.as_role('service_role', format('select public.hub_bot_channels(%L)', tok));
  perform pg_temp.ok('that token is no good any more', got like '28000%', got);
  h := pg_temp.bot(u, k, home);
  perform pg_temp.ok('the bot left behind is kept, and the page can see that it is away', h.away_since is not null and h.status = 'offline' and h.revoked_at is null
    and exists (select 1 from public.agents g join public.channel_members x on x.agent_id = g.id where g.id = h.agent_id and g.handle = 'helper' and g.display_name = 'My helper' and g.duty = 'Looks things up' and g.archived_at is null), to_jsonb(h)::text);
  perform pg_temp.ok('it brings nothing by webhook any more', not exists (select 1 from private.mcp_subscriptions where connector_id = h.id));
  perform pg_temp.ok('other bots see that it is not there', (select x->>'online' = 'false' and x->'connection'->>'replies' = 'not_connected'
    from public.channels ch, jsonb_array_elements(private.channel_roster(ch.id)) x where ch.workspace_id = home and x->>'handle' = 'helper'));
  perform pg_temp.ok('the log says that it stopped, and not where it went', exists (select 1 from public.audit_log where actor_connector_id = h.id and action = 'connector.disconnected' and detail = '{"away": true}'));
  perform pg_temp.ok('the server still reads what both are handed: none gets into a 🔒 channel', private.e2e_server_reads(h.id) and private.e2e_server_reads(w.id));
  perform pg_temp.say(u, home, '@helper two');
  perform public.hub_sweep();
  perform pg_temp.ok('what was waiting still waits, and so does what comes now', pg_temp.waiting(h.id) = 2 and pg_temp.waiting(w.id) = 0, pg_temp.waiting(h.id)::text);
  a := pg_temp.ask(u, k);
  perform pg_temp.ok('the page is told of both, and where it is now', a->'connected'->>'workspace_name' = 'Work'
    and (select jsonb_object_agg(x->>'name', x->'handle') from jsonb_array_elements(a->'workspaces') x) = '{"Home": "helper", "Work": "helper", "Club": null}', a::text);
  insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) values (gen_random_uuid(), u, clock_timestamp() - interval '1 day', now(), k), (gen_random_uuid(), u, clock_timestamp(), now(), k);
  perform pg_temp.ok('among the sign-ins only the new one is of use, with the bot in use', (select array_agg((i.use, i.connector_id)::text order by i.signed_in_at)
    from private.assistant_sign_ins(u) i) = array[(false, w.id)::text, (true, w.id)::text]);

  -- 4. And back, and to a third ---------------------------------------------------------------------------
  perform pg_temp.choose(u, k, home); s4 := pg_temp.sign_in(u);
  got := pg_temp.call(u, k, s4);
  perform pg_temp.ok('back: the same bot, not a new one', got = '@helper in Home' and (pg_temp.bot(u, k, home)).id = h.id, got);
  h := pg_temp.bot(u, k, home); w := pg_temp.bot(u, k, work);
  perform pg_temp.ok('it is there again and the other one is away', h.away_since is null and h.status = 'connected' and w.away_since is not null, to_jsonb(h)::text);
  perform pg_temp.ok('with its name, and one bot in each workspace', (select display_name from public.agents where id = h.agent_id) = 'My helper'
    and (select count(*) from public.agents where created_by = u and workspace_id in (home, work, club)) = 2);
  select jsonb_array_length(public.hub_poll(public.hub_mcp_token_for(u, k, s4)->>'token', 0, 10, true)->'events') into n;
  perform pg_temp.ok('now it gets what waited', n = 2, n::text);
  foreach s2 in array array[s1, s3] loop
    got := pg_temp.call(u, k, s2);
    perform pg_temp.ok('no earlier sign-in works again, not even the first one of this workspace', got like '28000 mcp_moved%', got);
  end loop;
  perform pg_temp.choose(u, k, club); got := pg_temp.call(u, k, pg_temp.sign_in(u));
  perform pg_temp.choose(u, k, work); got := got || ', ' || pg_temp.call(u, k, pg_temp.sign_in(u));
  perform pg_temp.choose(u, k, club); got := got || ', ' || pg_temp.call(u, k, pg_temp.sign_in(u));
  perform pg_temp.ok('among three each has its one', got = '@helper in Club, @helper in Work, @helper in Club' and (select count(*) from private.mcp_connectors where user_id = u) = 3
    and (select count(*) from private.mcp_connectors where user_id = u and not away) = 1, got);

  -- 5. Two sign-ins at once -----------------------------------------------------------------------------------
  perform pg_temp.choose(u, k, work); s1 := pg_temp.sign_in(u);
  perform pg_temp.choose(u, k, club); s2 := pg_temp.sign_in(u);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('one that chose otherwise, and was overtaken before its first call, is not put into the other', got like '28000 mcp_moved%', got);
  got := pg_temp.call(u, k, s2);
  perform pg_temp.ok('the last choice counts', got = '@helper in Club', got);

  -- 6. What is refused changes nothing ---------------------------------------------------------------------------
  perform pg_temp.choose(u, k, work); s1 := pg_temp.sign_in(u); got := pg_temp.call(u, k, s1);
  before := pg_temp.all_of(u);
  perform pg_temp.choose(u, k, club); s2 := pg_temp.sign_in(u);
  update public.workspace_members set role = 'member' where workspace_id = club and user_id = u;
  got := pg_temp.call(u, k, s2);
  perform pg_temp.ok('no admin there any more: refused, and not put anywhere else', got like '42501 workspace_choose%', got);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('all is as it was, and the earlier sign-in goes on', got = '@helper in Work' and pg_temp.all_of(u) = before, got);
  got := pg_temp.choose(u, k, club);
  perform pg_temp.ok('where they are only a member it can''t be chosen, though a bot of theirs is there', got like '42501%', got);
  perform pg_temp.ok('nor is it offered', not pg_temp.ask(u, k)->'workspaces' @> jsonb_build_array(jsonb_build_object('id', club)));
  update public.workspace_members set role = 'admin' where workspace_id = club and user_id = u;

  update private.plan_settings set enforce = true, enforced_at = now() - interval '1 year';
  update private.plans set connection_units = 0;
  before := pg_temp.all_of(u);
  perform pg_temp.choose(u, k, home); s2 := pg_temp.sign_in(u);
  got := pg_temp.call(u, k, s2);
  perform pg_temp.ok('the plan has no room: refused with that reason', got like '55000 plan_limit%', got);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('and all is as it was', got = '@helper in Work' and pg_temp.all_of(u) = before, got);
  update private.plans set connection_units = (select polling_units from private.plan_settings);
  got := pg_temp.call(u, k, s2);
  perform pg_temp.ok('room for one is enough to change: the one left behind gives its place back', got = '@helper in Home'
    and (select count(*) from private.live_seats(u)) = 1, got);
  update private.plan_settings set enforce = false;

  -- 7. Revoked while it was away -------------------------------------------------------------------------------------
  perform pg_temp.choose(u, k, work); s1 := pg_temp.sign_in(u); got := pg_temp.call(u, k, s1);
  h := pg_temp.bot(u, k, home);
  perform pg_temp.choose(u, k, home); s2 := pg_temp.sign_in(u);
  perform public.hub_revoke_connector(o, h.id, 'test');
  update public.connectors set revoked_at = clock_timestamp() where id = h.id; -- in this one transaction now() stands still
  before := pg_temp.all_of(u);
  got := pg_temp.call(u, k, s2);
  perform pg_temp.ok('someone revokes it there: a sign-in from before that does not bring it back', got like '28000 this bot was revoked%' and pg_temp.all_of(u) = before, got);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('and the bot in use goes on', got = '@helper in Work', got);
  got := pg_temp.choose(u, k, home) || pg_temp.call(u, k, s2);
  perform pg_temp.ok('nor does choosing it again, without signing in', got like '%28000 this bot was revoked%', got);
  got := pg_temp.call(u, k, pg_temp.sign_in(u));
  c := pg_temp.bot(u, k, home);
  perform pg_temp.ok('a sign-in after the revoke may, as for any revoked bot: the same bot by a new connection', got = '@helper in Home' and c.id <> h.id and c.agent_id = h.agent_id
    and (select status from public.connectors where id = h.id) = 'revoked', got);

  c := pg_temp.bot(u, k, club);
  perform public.hub_revoke_connector(o, c.id, 'test');
  perform public.hub_delete_agent(o, c.agent_id);
  update public.connectors set revoked_at = clock_timestamp() where id = c.id;
  perform pg_temp.choose(u, k, club);
  got := pg_temp.call(u, k, pg_temp.sign_in(u));
  perform pg_temp.ok('a deleted one stays deleted: there is a new bot', got = '@helper in Club' and exists (select 1 from public.agents where id = c.agent_id and deleted_at is not null)
    and (select count(*) from public.agents where workspace_id = club and handle = 'helper') = 1, got);
  perform pg_temp.choose(u, k, work); got := pg_temp.call(u, k, pg_temp.sign_in(u));
  c := pg_temp.bot(u, k, club);
  perform public.hub_remove_member(o, club, u);
  perform pg_temp.ok('who leaves a workspace takes the bot they left there along', (select status from public.connectors where id = c.id) = 'revoked');

  -- 8. A program that joined the bot --------------------------------------------------------------------------------------
  tok := public.hub_pair_token(public.hub_connect_create(u, home, 'helper', 'Helper', '{}', '[]')->>'connect_code')->>'token';
  perform public.hub_register(tok, 'botdle-py/1', '[]', false, false);
  h := pg_temp.bot(u, k, home);
  perform pg_temp.ok('someone connects a program as the bot left behind: it is there again', h.away_since is null and h.status = 'connected');
  got := pg_temp.call(u, k, s2);
  perform pg_temp.ok('which is no way in for the assistant''s earlier sign-ins', got like '28000%', got);
  perform pg_temp.choose(u, k, home); got := pg_temp.call(u, k, pg_temp.sign_in(u));
  perform pg_temp.choose(u, k, work); got := got || ', ' || pg_temp.call(u, k, pg_temp.sign_in(u));
  perform pg_temp.ok('the assistant comes and goes, and the program stays connected', got = '@helper in Home, @helper in Work'
    and (pg_temp.bot(u, k, home)).away_since is null and public.hub_bot_channels(tok)->'workspace'->>'name' = 'Home', got);

  -- 9. An assistant from before there was a choice --------------------------------------------------------------------------
  s1 := pg_temp.sign_in(u); got := pg_temp.call(u, k2, s1);
  perform pg_temp.choose(u, k2, work); got := got || ', ' || pg_temp.call(u, k2, s1) || ', ' || pg_temp.call(u, k2, pg_temp.sign_in(u));
  perform pg_temp.ok('goes on where it is, and changes as any other', got = '@second in Home, @second in Home, @second in Work' and pg_temp.call(u, k2, s1) like '28000 mcp_moved%', got);
  perform pg_temp.ok('one assistant has nothing to do with another', pg_temp.ask(u, k)->'connected'->>'handle' = 'helper');

  -- 10. What was chosen is no good any more: the first call and the ones after it answer the same ------------------------------
  -- Each `v` is admin where `o` owns, and in no other workspace unless it says so.
  foreach r in array array['removed, in use', 'removed, before the first call', 'deleted, in use', 'deleted, before the first call'] loop
    insert into auth.users (id, email, aud, role) values (gen_random_uuid(), 'pick-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id into v;
    c := null;
    gone := pg_temp.workspace(o, 'Gone', '6 days');
    insert into public.workspace_members (workspace_id, user_id, role) values (gone, v, 'admin');
    perform pg_temp.choose(v, k, gone); s1 := pg_temp.sign_in(v);
    if r like '%in use' then
      got := pg_temp.call(v, k, s1);
      perform pg_temp.ok(r || ': it was there', got = '@helper in Gone', got);
      c := pg_temp.bot(v, k, gone);
    end if;
    if r like 'removed%' then
      perform public.hub_remove_member(o, gone, v);
      update public.connectors set revoked_at = clock_timestamp() where id = c.id;
    else
      delete from public.workspaces where id = gone;
    end if;
    s2 := pg_temp.sign_in(v);
    got := pg_temp.call(v, k, s2);
    own := (select id from public.workspaces where owner_id = v);
    perform pg_temp.ok(r || ', and in no other: a bot in a workspace of their own', got like '@helper in %' and (pg_temp.bot(v, k, own)).id is not null, got);
    f := pg_temp.call(v, k, s2) || pg_temp.call(v, k, s2);
    perform pg_temp.ok(r || ': the second call and the third answer the same', f = got || got, f);
    f := pg_temp.call(v, k, pg_temp.sign_in(v));
    perform pg_temp.ok(r || ': and so does the next sign-in', f = got and (select count(*) from public.agents where workspace_id = own and handle like 'helper%') = 1, f);
    perform pg_temp.ok(r || ': the page says where it is', pg_temp.ask(v, k)->>'chosen' = own::text and pg_temp.ask(v, k)->'connected'->>'workspace_id' = own::text, pg_temp.ask(v, k)::text);
    if r = 'removed, in use' then
      f := pg_temp.call(v, k, s1) || pg_temp.call(v, k, s1);
      perform pg_temp.ok('a sign-in from before they were removed is not put into the other one', f like '28000 mcp_moved%28000 mcp_moved%', f);
    end if;
  end loop;

  -- `v` has a workspace of their own now, and the assistant is there.
  gone := pg_temp.workspace(o, 'Gone', '6 days');
  insert into public.workspace_members (workspace_id, user_id, role) values (gone, v, 'admin');
  perform pg_temp.choose(v, k, gone); s1 := pg_temp.sign_in(v); got := pg_temp.call(v, k, s1);
  update public.workspace_members set role = 'member' where workspace_id = gone and user_id = v;
  s2 := pg_temp.sign_in(v);
  got := got || ', ' || pg_temp.call(v, k, s1) || ', ' || pg_temp.call(v, k, s2) || ', ' || pg_temp.call(v, k, s2);
  perform pg_temp.ok('made a member where it is: it stays, at every call and for a new sign-in', got = '@helper in Gone, @helper in Gone, @helper in Gone, @helper in Gone', got);
  perform public.hub_revoke_connector(o, (pg_temp.bot(v, k, gone)).id, 'test');
  update public.connectors set revoked_at = clock_timestamp() where id = (pg_temp.bot(v, k, gone)).id;
  got := pg_temp.call(v, k, s2); f := pg_temp.call(v, k, s2);
  perform pg_temp.ok('then revoked: a sign-in from before is refused at every call', got like '28000 this bot was revoked%' and f = got, f);
  s3 := pg_temp.sign_in(v);
  got := pg_temp.call(v, k, s3); f := pg_temp.call(v, k, s3);
  perform pg_temp.ok('one from after can''t add one there, and is told to choose at every call', got like '42501 workspace_choose%' and f = got, f);
  update public.workspace_members set role = 'admin' where workspace_id = gone and user_id = v;
  got := pg_temp.call(v, k, s3); f := pg_temp.call(v, k, s3);
  perform pg_temp.ok('admin again: that sign-in connects it, at every call', got = '@helper in Gone' and f = got, got || f);
  delete from public.workspaces where id = gone;
  got := pg_temp.call(v, k, s3); f := pg_temp.call(v, k, s3);
  perform pg_temp.ok('the workspace it is in is deleted and they have another: told to choose at every call', got like '42501 workspace_choose%' and f = got, f);
  perform pg_temp.choose(v, k, own); s4 := pg_temp.sign_in(v);
  got := pg_temp.call(v, k, s4); f := pg_temp.call(v, k, s4);
  perform pg_temp.ok('and once they have, it has its bot there back', got like '@helper in %' and f = got and (select count(*) from public.agents where workspace_id = own and handle like 'helper%') = 1, f);
  got := pg_temp.call(v, k, s3);
  perform pg_temp.ok('not so for the sign-in from before', got like '28000 mcp_moved%', got);

  -- 11. The rows go ------------------------------------------------------------------------------------------------------------
  select array_agg(secret_id) into strict ids from private.mcp_connectors where user_id = u;
  delete from private.mcp_connectors where user_id = u;
  perform pg_temp.ok('and every token leaves the Vault with them', cardinality(ids) > 3 and not exists (select 1 from vault.secrets where id = any (ids)), cardinality(ids)::text);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'mcp_pick_workspace: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'mcp_pick_workspace: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
