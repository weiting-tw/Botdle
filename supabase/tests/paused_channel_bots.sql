-- Checks for the paused_channel_bots migration: no bot comes into a channel that
-- is paused, whoever adds it and however. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
grant all on pg_temp.fails, pg_temp.ran to public;
grant usage on sequence pg_temp.fails_n_seq to public;
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
-- 'ok:<rows>', or SQLSTATE and message of running a statement.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok:' || n;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.as_user(p_user uuid, p_sql text, p_client text default null) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated')
    || case when p_client is null then '{}' else jsonb_build_object('client_id', p_client) end)::text, true);
  set local role authenticated;
  got := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
-- What a hub function returns, called as the Edge Functions call it.
create function pg_temp.value(p_sql text) returns text language plpgsql as $$
declare got text;
begin
  execute p_sql into got;
  return got;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.hub(p_sql text) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
  set local role service_role;
  got := pg_temp.value(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
create function pg_temp.inside(p_ch uuid, p_agent uuid) returns boolean language sql as $$
  select exists (select 1 from public.channel_members where channel_id = p_ch and agent_id = p_agent);
$$;
-- A person adds a bot from the web page: the row goes straight into the table.
create function pg_temp.add(p_user uuid, p_ws uuid, p_ch uuid, p_agent uuid) returns text language sql as $$
  select pg_temp.as_user(p_user, format(
    'insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by) values (%L, %L, ''agent'', %L, ''post'', %L)', p_ws, p_ch, p_agent, p_user));
$$;
create function pg_temp.add_as_agent(p_user uuid, p_ws uuid, p_ch uuid, p_agent uuid, p_client uuid) returns text language sql as $$
  select pg_temp.as_user(p_user, format(
    'insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by) values (%L, %L, ''agent'', %L, ''post'', %L)', p_ws, p_ch, p_agent, p_user), p_client::text);
$$;
create function pg_temp.connect(p_user uuid, p_ws uuid, p_handle text, p_chs uuid[]) returns text language sql as $$
  select pg_temp.hub(format('select public.hub_connect_create(%L, %L, %L, null, %L::uuid[], ''[]'')', p_user, p_ws, p_handle, p_chs));
$$;
create function pg_temp.pause(p_user uuid, p_ch uuid, p_on boolean) returns text language sql as $$
  select pg_temp.as_user(p_user, format('update public.channels set paused_at = %s where id = %L', case when p_on then 'now()' else 'null' end, p_ch));
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws
  p uuid := gen_random_uuid();   -- member of ws who made the channel `side`
  q uuid := gen_random_uuid();   -- member of ws
  x uuid := gen_random_uuid();   -- owner of another workspace
  client uuid := gen_random_uuid(); client2 uuid := gen_random_uuid(); sess uuid := gen_random_uuid();
  ws uuid; gen uuid; side uuid; secret uuid; old_ uuid; new_ uuid; echo uuid; who uuid; c uuid;
  t_old text; got text; code text; none text; r jsonb;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'paused-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', p) returning id into side;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'secret', u, 'private') returning id into secret;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, side, 'human', q, 'post');
  t_old := public.hub_pair_token(public.hub_connect_create(u, ws, 'old', 'Old', array[gen, side], '[]')->>'connect_code')->>'token';
  perform public.hub_connect_create(u, ws, 'new', 'New', array[gen], '[]');
  select id into old_ from public.agents where workspace_id = ws and handle = 'old';
  select id into new_ from public.agents where workspace_id = ws and handle = 'new';
  select id into echo from public.agents where workspace_id = ws and handle = 'echo';

  -- What a person who may not add a bot gets, before anything is paused.
  none := pg_temp.add(q, ws, side, new_);
  perform pg_temp.ok('a member adds no bot to a channel', none like '42501%', none);

  perform pg_temp.ok('an admin pauses', pg_temp.pause(v, side, true) = 'ok:1' and pg_temp.pause(u, secret, true) = 'ok:1');

  -- 1. A new bot, or a code for one ------------------------------------------------
  foreach who in array array[u, v] loop
    got := pg_temp.connect(who, ws, 'fresh', array[gen, side]);
    perform pg_temp.ok('no code for a new bot in a paused channel, for the owner nor an admin', got like '55000 channel_paused%', got);
  end loop;
  perform pg_temp.ok('and nothing is left of it', not exists (select 1 from public.agents where workspace_id = ws and handle = 'fresh'));
  got := pg_temp.connect(p, ws, 'fresh', array[side]);
  perform pg_temp.ok('a member gets no code, as before', got like '42501%', got);
  got := pg_temp.connect(u, ws, 'fresh', array[gen]);
  perform pg_temp.ok('in the other channels only, it works', got like '{%', got);

  code := public.hub_pair_start('Paired', 'polling', '[]', 'test')->>'user_code';
  got := pg_temp.hub(format('select public.hub_pair_approve(%L, %L, %L, ''paired'', null, %L::uuid[])', u, code, ws, array[side]));
  perform pg_temp.ok('nor is a pairing code approved into one', got like '55000 channel_paused%', got);
  got := pg_temp.hub(format('select public.hub_pair_approve(%L, %L, %L, ''paired'', null, %L::uuid[])', u, code, ws, array[gen]));
  perform pg_temp.ok('the code is still good for another channel', got like '{%', got);

  -- 2. A bot that is in the workspace already ---------------------------------------
  foreach who in array array[u, v, p] loop -- p manages this channel only
    got := pg_temp.add(who, ws, side, new_);
    perform pg_temp.ok('whoever manages the channel is refused, and told why', got like '55000 channel_paused%', got);
  end loop;
  perform pg_temp.ok('a member who manages nothing gets the same answer as before the pause', pg_temp.add(q, ws, side, new_) = none, pg_temp.add(q, ws, side, new_));
  perform pg_temp.ok('nor an agent with the owner''s sign-in', pg_temp.add_as_agent(u, ws, side, new_, client) = none, pg_temp.add_as_agent(u, ws, side, new_, client));
  perform pg_temp.ok('nor does anyone learn of a pause they can''t see', pg_temp.add(x, ws, side, new_) = none and pg_temp.add(q, ws, secret, new_) = none, pg_temp.add(x, ws, side, new_));
  got := pg_temp.hub(format('insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (%L, %L, ''agent'', %L, ''post'') returning id', ws, side, new_));
  perform pg_temp.ok('server code is refused as well', got like '55000 channel_paused%', got);
  got := pg_temp.hub(format('select public.hub_enable_hosted_echo(%L, %L, %L::uuid[])', u, ws, array[side]));
  perform pg_temp.ok('and the built-in bot', got like '55000 channel_paused%', got);
  perform pg_temp.ok('none of them came in', (select count(*) from public.channel_members where channel_id = side and kind = 'agent') = 1);

  -- 3. Who was in it stays, and can get a new code -----------------------------------
  perform pg_temp.ok('a bot that was in it still is', pg_temp.inside(side, old_));
  got := pg_temp.connect(u, ws, 'old', array[side]);
  perform pg_temp.ok('its owner makes a new code for it', got like '{%' and pg_temp.inside(side, old_), got);
  got := pg_temp.hub(format('select public.hub_set_member_channels(%L, %L, %L, %L::uuid[])', u, ws, q, array[gen, side]));
  perform pg_temp.ok('people are added as before', got not like '_____ %', got);
  r := public.hub_bot_channels(t_old);
  perform pg_temp.ok('a bot is told which of its channels is paused',
    r->'channels' @> '[{"name": "side", "paused": true}, {"name": "general", "paused": false}]', r->>'channels');

  -- 4. An MCP agent that signs in goes into #general by itself ------------------------
  foreach c in array array[client, client2] loop
    execute format('insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
      values (%L, %L, ''http://localhost/cb'', ''authorization_code'', %L, ''none'')', c,
      (select e.enumlabel from pg_enum e join pg_attribute a on a.atttypid = e.enumtypid
        where a.attrelid = 'auth.oauth_clients'::regclass and a.attname = 'registration_type' order by e.enumsortorder limit 1),
      case when c = client then 'Early' else 'Late' end);
  end loop;
  insert into auth.sessions (id, user_id, created_at, updated_at) values (sess, u, now(), now());
  perform pg_temp.pause(u, gen, true);
  got := pg_temp.hub(format('select public.hub_mcp_token_for(%L, %L, %L)', u, client, sess));
  select id into new_ from public.agents where workspace_id = ws and handle = 'early';
  perform pg_temp.ok('it signs in while #general is paused, and is in no channel', got like '{%' and new_ is not null
    and not exists (select 1 from public.channel_members where agent_id = new_), got);
  got := pg_temp.hub(format('select public.hub_enable_hosted_echo(%L, %L, %L::uuid[])', u, ws, array[gen]));
  perform pg_temp.ok('the built-in bot, which is in #general, stays without an error', got like '{%' and pg_temp.inside(gen, echo), got);

  -- 5. Going on ----------------------------------------------------------------------
  perform pg_temp.pause(v, side, false); perform pg_temp.pause(v, gen, false);
  perform pg_temp.ok('resumed: a bot is added', pg_temp.add(p, ws, side, new_) = 'ok:1', pg_temp.add(p, ws, side, new_));
  got := pg_temp.connect(u, ws, 'after', array[gen, side]);
  perform pg_temp.ok('and a new one made there', got like '{%', got);
  got := pg_temp.hub(format('select public.hub_mcp_token_for(%L, %L, %L)', u, client2, sess));
  perform pg_temp.ok('an MCP agent goes into #general again', pg_temp.inside(gen, (select id from public.agents where workspace_id = ws and handle = 'late')), got);
  perform pg_temp.ok('and the one that was there is still there', pg_temp.inside(side, old_));

  if exists (select 1 from pg_temp.fails) then
    raise exception 'paused_channel_bots: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'paused_channel_bots: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
